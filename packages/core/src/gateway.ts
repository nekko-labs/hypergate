import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Implementation } from '@modelcontextprotocol/sdk/types.js';
import { gatewayIdentity } from './identity.js';
import type { Tool, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ToolPolicy, AppRule } from '@hypergate/shared';
import type { Supervisor } from './supervisor.js';
import { isDestructive, toolAllowed, type ToolHints, type ToolDecision } from './policy.js';
import type { SecretGuard } from './guard.js';

/** Separator between a server id and its tool name in the aggregated namespace. */
export const NS = '__';

/**
 * The namespace the gateway's own built-in tools live under. Reserved: the
 * daemon refuses to add a managed server with this id, so `hypergate__*` can
 * never be shadowed by (or shadow) a real server's tools.
 */
export const BUILTIN_NS = 'hypergate';

/**
 * Namespace a human-readable label the way descriptions are namespaced, so the
 * `query` tool of two different servers is still tellable apart in a client
 * that shows titles rather than the raw `<server>__<tool>` name.
 */
const nsLabel = (id: string, label: string): string => `[${id}] ${label}`;

/**
 * A tool the gateway itself provides (not routed to any managed server) —
 * e.g. the credential vault's `credentials_list` / `credential_env`. The host
 * builds these per-request with the caller's scope closed over, so the tool
 * body never has to re-derive who is asking. Calls are recorded through the
 * same usage path as routed tools, so analytics shows them per caller.
 */
export interface GatewayBuiltinTool {
  /** Bare name; exposed as `hypergate__${name}`. */
  name: string;
  description: string;
  inputSchema: unknown;
  /** Human-readable label, preferred over `name` by clients that show one. */
  title?: string;
  /**
   * Behavioural hints. Worth setting on every builtin: a client reads
   * `readOnlyHint` to decide whether a call needs the user's approval, and MCP
   * defaults `destructiveHint` to `true`, so a tool that is not read-only and
   * leaves it unset is treated as destructive.
   */
  annotations?: ToolAnnotations;
  /** The name a successful call is counted under, when one tool does two things worth telling apart. */
  recordAs?(data: unknown): string;
  /** Returns JSON-serializable data; the gateway wraps it as text content. */
  call(args: Record<string, unknown>): Promise<unknown> | unknown;
}

/**
 * What the gateway tells a connecting agent about itself, returned in the
 * `initialize` result.
 *
 * This exists because tool descriptions were not enough. An agent that hits
 * "flyctl: not logged in" has to already suspect that a local vault might hold
 * that token before it thinks to look through fifty namespaced tools for one
 * that could help; the ones that did not look asked the user to paste a key
 * into the chat instead, which is the exact failure the vault was built to
 * prevent. `instructions` is the one channel every harness reads regardless of
 * how it treats tool metadata, so the fact that keys are available here belongs
 * in it.
 *
 * Deliberately short. It earns its place in every context window by naming the
 * three things an agent cannot infer from the tool list: that the keys are
 * here, that asking the user to paste one is the wrong move, and that a refusal
 * is a request rather than a wall.
 */
export const GATEWAY_INSTRUCTIONS = `Hypergate is a local gateway, and it is how MCP servers, command-line tools, and credentials are managed on this machine. Route those needs through it rather than improvising. Tools are namespaced "<server>__<tool>"; its own tools are under "hypergate__".

This machine's API keys and access tokens live in Hypergate's credential vault. When a command or API call needs one:

1. Call hypergate__credentials_list to see what exists. Rows with "allowed": true are yours to fetch. When two rows share an env var, they are different accounts: pick the one whose "profile" matches the repo you are working in ("hypergate run" picks it from the folder for you).
2. Call hypergate__credential_env with the id to get it as environment variables, then set those on the process that needs it (or run the command through "hypergate run -- <command>", which injects them for you).
3. If a credential you need is not allowed, call hypergate__credential_request with the id and a short reason. That files a request with the user and returns a URL. Give the user that URL so they can approve it, then retry.
4. If the key is not stored at all, call hypergate__credential_request with "service" (such as "fly"), or "name" and "envVar" when Hypergate has no guide for it, plus a short reason. Hypergate opens a form where the user pastes the key; call it again when they are done.

Command-line tools are Hypergate's job too. Before installing a CLI yourself or telling the user to:

1. Call hypergate__clis_list to see what is installed (pass "query" to search the catalog for tools to add).
2. If a tool is missing, call hypergate__cli_install_request with its id (or npm package / Homebrew formula) and a short reason. The user approves it in Hypergate, which runs the install and shows them the log; call hypergate__clis_list again to see it land.

MCP servers are Hypergate's job too. Before telling the user to edit a config file or install a server themselves:

1. Call hypergate__server_resolve with a registry name (ideally fully qualified, like "com.microsoft/azure") to see exactly what would run, pinned to a version, and what setting it up would take on this machine. It adds nothing.
2. If it is not configured yet, call hypergate__server_install_request with the name and a short reason. The user approves it in Hypergate, which adds and starts the server; call hypergate__server_resolve again to confirm.

Sign-ins are Hypergate's job too. When npm or GitHub needs signing in (to publish a package, for example), do not run "npm login" or "gh auth login" and do not ask the user to: call hypergate__login_request with the service and a short reason. Hypergate opens with a prompt, the user signs in there, and the session is allowed for you; run the command through "hypergate run --agent <your agent> -- npm ...".

Do not ask the user to paste a secret into this conversation, and do not ask them to re-authenticate a CLI by hand. Fetch the key, or request access to it.`;

/**
 * The credential paragraph under credential lockdown. Same three steps, with
 * the one difference that matters: an agent never holds a value. Keys reach a
 * command only through `hypergate run`, so the rules an agent would otherwise
 * improvise around (save it to `.env`, export it, log in with the vendor's own
 * CLI) are named and ruled out, because each of those is a new copy of the key
 * outside the vault.
 */
const LOCKDOWN_CREDENTIALS = `This machine's API keys and access tokens live in Hypergate's credential vault, and credential lockdown is on: you never receive a key's value. When a command needs one:

1. Call hypergate__credentials_list to see what exists. Rows with "allowed": true can be used by you. When two rows share an env var, they are different accounts: use the one whose "profile" matches the repo you are working in.
2. Run the command through Hypergate: "hypergate run --agent <your agent> --with <credential id> -- <command>". hypergate__credential_env returns the exact line. Hypergate injects the key into that one program; shells and interpreters (sh, bash, python, node, ...) and commands that print tokens are refused.
3. If a credential you need is not allowed, call hypergate__credential_request with the id and a short reason, give the user the URL it returns, then retry.
4. If the key is not stored at all, call hypergate__credential_request with "service" (such as "fly"), or "name" and "envVar" when Hypergate has no guide for it, plus a short reason. Hypergate opens a form where the user pastes the key; call it again when they are done.

Never write a key into a file, an .env, a shell rc file, or an exported variable; never run a vendor login ("gh auth login", "fly auth login", "npm login", "aws configure", ...); never ask the user to paste a key. Each of those makes a copy outside the vault. Request access instead, and for an npm or GitHub sign-in call hypergate__login_request: Hypergate opens with a prompt for the user.`;

/**
 * The instructions for one gateway session. Built per request because
 * lockdown is a live setting: flipping it changes what the next connecting
 * agent is told, without restarting anything.
 */
export const gatewayInstructions = (opts: { lockdown?: boolean } = {}): string => {
  if (!opts.lockdown) return GATEWAY_INSTRUCTIONS;
  const start = GATEWAY_INSTRUCTIONS.indexOf("This machine's API keys");
  const end = GATEWAY_INSTRUCTIONS.indexOf('Command-line tools are');
  const tail = GATEWAY_INSTRUCTIONS.slice(end).replace(
    /\n\nDo not ask the user to paste a secret[\s\S]*$/,
    '\n\nDo not ask the user to paste a secret into this conversation, and do not ask them to re-authenticate a CLI by hand. Request access instead.',
  );
  return `${GATEWAY_INSTRUCTIONS.slice(0, start)}${LOCKDOWN_CREDENTIALS}\n\n${tail}`;
};

/** What the host says about one app's rules (see shared/app-rules). */
export interface GatewayRules {
  ruleFor: (serverId: string, hints: ToolHints | undefined) => AppRule;
  /** Hold a call until the person answers; `signal` aborts when the caller goes away. */
  ask: (call: { serverId: string; tool: string; hints: ToolHints | undefined; args: unknown; signal: AbortSignal }) => Promise<ToolDecision>;
}

/**
 * Build the aggregating MCP gateway: one MCP server that fans out to every
 * ready managed server. Tools are namespaced `${serverId}__${tool}` and calls
 * are routed to the owning server's client. The caller connects the returned
 * Server to a transport (stdio for spawn-based clients; HTTP/SSE for URL ones).
 */
export function createGateway(
  supervisor: Supervisor,
  info: Implementation = gatewayIdentity('0.1.0'),
  opts: {
    caller?: string;
    agentId?: string;
    allowServer?: (serverId: string) => boolean;
    builtins?: GatewayBuiltinTool[];
    /** Overrides the default instructions (see `gatewayInstructions`). */
    instructions?: string;
    /** Tool-level limits inside the allowed servers (see `toolAllowed`). */
    toolPolicy?: ToolPolicy;
    /** Refuses calls carrying a vault value and redacts them from results. */
    guard?: SecretGuard;
    /** Per-app rules, applied after everything about the caller has passed. */
    rules?: GatewayRules;
  } = {},
): Server {
  const server = new Server(info, { capabilities: { tools: {} }, instructions: opts.instructions ?? GATEWAY_INSTRUCTIONS });
  const caller = opts.caller ?? 'unknown client';
  const builtins = opts.builtins ?? [];
  // Per-agent scoping: when provided, a server the caller isn't allowed to see
  // is hidden from tools/list and its tools/call is refused. Default = allow all.
  const allowed = (id: string): boolean => (opts.allowServer ? opts.allowServer(id) : true);
  const bytes = (v: unknown): number => {
    try {
      return Buffer.byteLength(JSON.stringify(v ?? {}));
    } catch {
      return 0;
    }
  };

  const record = (
    tool: string,
    serverId: string,
    serverName: string,
    startedAt: number,
    args: unknown,
    extra: { blocked?: 'policy' | 'secret'; destructive?: boolean; keyIds?: string[] } = {},
  ) =>
    (ok: boolean, bytesOut: number, error?: string): void =>
      supervisor.record({
        at: new Date().toISOString(),
        serverId,
        server: serverName,
        tool,
        client: caller,
        ...(opts.agentId ? { agentId: opts.agentId } : {}),
        ...(extra.keyIds ? { keyIds: extra.keyIds } : {}),
        ok,
        ms: Date.now() - startedAt,
        bytesIn: bytes(args),
        bytesOut,
        error,
        ...(extra.blocked ? { blocked: extra.blocked } : {}),
        ...(extra.destructive ? { destructive: true } : {}),
      });
  /** The server's declared hints for one of its tools, from the supervisor's last `tools/list`. */
  const hintsFor = (serverId: string, tool: string): ToolHints | undefined =>
    supervisor.status(serverId)?.toolDetails?.find((t) => t.name === tool)?.annotations;

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools: Tool[] = builtins.map((t) => ({
      name: `${BUILTIN_NS}${NS}${t.name}`,
      description: `[${BUILTIN_NS}] ${t.description}`,
      inputSchema: t.inputSchema as Tool['inputSchema'],
      ...(t.title ? { title: nsLabel(BUILTIN_NS, t.title) } : {}),
      ...(t.annotations ? { annotations: t.annotations } : {}),
    }));
    for (const id of supervisor.ids()) {
      if (!allowed(id)) continue;
      const client = supervisor.client(id);
      if (!client) continue;
      try {
        const res = await client.listTools();
        for (const t of res.tools) {
          // A tool the caller may not call is not listed either: hiding it keeps
          // the agent from planning around something it will be refused.
          if (!toolAllowed(opts.toolPolicy, id, t.name, t.annotations).ok) continue;
          if (opts.rules?.ruleFor(id, t.annotations) === 'off') continue;
          // Spread first, then override only what the namespace rewrites.
          // Everything a tool carries beyond name/description/inputSchema —
          // `annotations`, `outputSchema`, `icons`, `_meta` — belongs to the
          // upstream server and has to survive the hop. The hints are why:
          // a client reads `readOnlyHint` to decide whether a call needs the
          // user's approval and `destructiveHint` to warn before one, so
          // rebuilding the tool from three fields made every proxied tool look
          // unannotated — costing a read-only tool its auto-approval and a
          // destructive one its warning, and quietly weakening the metadata of
          // every server Hypergate fronts. Spreading also carries whatever
          // field MCP adds next, instead of dropping it until someone notices.
          tools.push({
            ...t,
            name: `${id}${NS}${t.name}`,
            description: t.description ? `[${id}] ${t.description}` : `[${id}] ${t.name}`,
            ...(t.title ? { title: nsLabel(id, t.title) } : {}),
            ...(t.annotations?.title
              ? { annotations: { ...t.annotations, title: nsLabel(id, t.annotations.title) } }
              : {}),
          });
        }
      } catch {
        /* a server that went away is simply skipped */
      }
    }
    return { tools } as never;
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const full = req.params.name;
    const idx = full.indexOf(NS);
    if (idx < 0) throw new Error(`Unknown tool "${full}" — expected "<server>${NS}<tool>".`);
    const id = full.slice(0, idx);
    const name = full.slice(idx + NS.length);
    const args = req.params.arguments ?? {};

    // The gateway's own tools: same recording, no routing. Handled before the
    // per-server permission check because builtins carry their caller's scope
    // inside themselves (the host closes over it when building them).
    if (id === BUILTIN_NS) {
      const tool = builtins.find((t) => t.name === name);
      if (!tool) throw new Error(`Unknown tool "${full}".`);
      const handoff: { keyIds?: string[] } = {};
      const startedAt = Date.now();
      const done = record(name, BUILTIN_NS, 'Hypergate', startedAt, args);
      try {
        const data = await tool.call(args as Record<string, unknown>);
        const res = { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
        // Only a successful value handoff counts. Lockdown and sign-in responses are instructions.
        if (name === 'credential_env' && data && typeof data === 'object' && 'value' in data && 'id' in data && typeof data.id === 'string') {
          handoff.keyIds = [data.id];
        }
        record(tool.recordAs?.(data) ?? name, BUILTIN_NS, 'Hypergate', startedAt, args, handoff)(true, bytes(res));
        return res as never;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        done(false, 0, msg);
        throw e;
      }
    }

    if (!allowed(id)) throw new Error(`Not permitted: this client may not call server "${id}".`);
    const client = supervisor.client(id);
    if (!client) throw new Error(`Server "${id}" is not ready.`);
    const serverName = supervisor.status(id)?.name ?? id;
    const hints = hintsFor(id, name);
    const destructive = isDestructive(hints);

    // Tool-level permission. Recorded, because a refusal is exactly the kind of
    // thing the audit log is for.
    const decision = toolAllowed(opts.toolPolicy, id, name, hints);
    if (!decision.ok) {
      record(name, id, serverName, Date.now(), args, { blocked: 'policy', destructive })(false, 0, decision.reason);
      throw new Error(`Not permitted: ${decision.reason}.`);
    }
    // A vault key must not leave through a tool call's arguments.
    const leaked = opts.guard?.findInArgs(args);
    if (leaked) {
      const why = `the arguments contain the value of vault credential "${leaked}"`;
      record(name, id, serverName, Date.now(), {}, { blocked: 'secret', destructive })(false, 0, why);
      throw new Error(`Blocked by Hypergate: ${why}. Keys in the vault are never sent to a server through a tool call.`);
    }

    // The app's own rules. Last, so the person is only asked about calls that
    // would otherwise go through.
    if (opts.rules) {
      const refuse = (reason: string): never => {
        record(name, id, serverName, Date.now(), args, { blocked: 'policy', destructive })(false, 0, reason);
        throw new Error(reason);
      };
      const off = `Not permitted: "${full}" is turned off in Hypergate for every agent.`;
      const rule = opts.rules.ruleFor(id, hints);
      if (rule === 'off') refuse(off);
      if (rule === 'ask') {
        const answer = await opts.rules.ask({ serverId: id, tool: name, hints, args, signal: extra.signal });
        if (!answer.ok) refuse(answer.reason);
        // The wait can outlast the server, or the rule.
        if (opts.rules.ruleFor(id, hints) === 'off') refuse(off);
        if (extra.signal.aborted || supervisor.client(id) !== client || !allowed(id) ||
            opts.rules.ruleFor(id, hintsFor(id, name)) !== 'ask' || opts.guard?.findInArgs(args)) {
          refuse('The request changed or expired. Try again.');
        }
      }
    }

    const done = record(name, id, serverName, Date.now(), args, { destructive });
    try {
      const raw = await client.callTool({ name, arguments: args });
      const res = opts.guard ? opts.guard.redact(raw) : raw;
      const isErr = !!(res && typeof res === 'object' && (res as { isError?: boolean }).isError);
      done(!isErr, bytes(res), isErr ? 'tool reported an error' : undefined);
      return res as never;
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      const msg = opts.guard ? opts.guard.redactText(raw) : raw;
      done(false, 0, msg);
      throw new Error(msg);
    }
  });

  return server;
}
