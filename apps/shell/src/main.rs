//! `hypergate` — the desktop shell and CLI for the Hypergate daemon.
//!
//! One binary, several jobs, all of them thin:
//!
//!   • `hypergate app`          the desktop app (manager window + tray agent)
//!   • `hypergate tray`         the per-user logon agent (tray icon + menu)
//!   • `hypergate start|stop|…` a CLI over the daemon's existing HTTP API
//!   • `hypergate add|call|…`   managing servers and driving the gateway
//!   • `hypergate sandbox-exec` the resource-limit launcher the supervisor uses
//!   • `hypergate update`       check for a newer release, and install it
//!   • `hypergate secret`       OS keychain access, including for the daemon
//!   • `hypergate cred`         the credential vault: store, roll, delete, grant
//!   • `hypergate run`          run a command with vault credentials in its env
//!   • `hypergate mcp-headers`  the credential a connected client fetches
//!
//! Nothing here reimplements daemon logic. The CLI is a client of the same API
//! the web UI calls, so there is exactly one source of truth for behaviour.

mod api;
mod authorize;
mod autostart;
mod commands;
mod daemon;
mod git_credential;
mod icon;
mod logging;
mod menu;
mod notify;
mod npm_approval;
mod paths;
mod sandbox;
mod secrets;
mod shortcut;
#[cfg(windows)]
mod taskbar;
mod tray;
mod update;
mod window;

use std::io::Read;
use std::process::ExitCode;
use std::time::Duration;

use clap::{Parser, Subcommand};
use serde_json::{Value, json};

#[derive(Parser)]
#[command(
    name = "hypergate",
    version,
    about = "Local-first runtime and gateway for MCP servers",
    long_about = None
)]
struct Cli {
    /// Emit one machine-readable JSON envelope instead of human output.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Subcommand)]
#[allow(clippy::large_enum_variant)]
enum Command {
    /// Open the desktop app: the manager window plus the tray agent.
    App,
    /// Run the tray agent in the foreground (what the login item launches).
    Tray,
    /// Turn Hypergate on: the daemon, a launcher on first run, and the manager.
    Start {
        /// Don't open the manager UI in a browser.
        #[arg(long = "no-open")]
        no_open: bool,
        /// Don't create a launcher, even on the first run.
        #[arg(long = "no-shortcut")]
        no_shortcut: bool,
        /// Also put an icon on the desktop (Windows), now and not just first run.
        #[arg(long)]
        desktop: bool,
    },
    /// Stop a daemon started by this shell.
    Stop,
    /// Restart the daemon.
    Restart,
    /// Check for a newer Hypergate, and optionally install it.
    Update {
        /// Install the update and restart Hypergate.
        #[arg(long)]
        apply: bool,
    },
    #[command(name = "internal-apply-macos", hide = true)]
    InternalApplyMacos {
        version: String,
        sha256: String,
        dmg: String,
        app: String,
    },
    /// Git's credential helper protocol, answered from the GitHub token
    /// `hypergate run` put in this process's environment. `hypergate run`
    /// names it for git per process; it is never written to git config.
    #[command(name = "git-credential", hide = true)]
    GitCredential {
        /// `get`, `store` or `erase`; only `get` is answered.
        op: String,
    },
    #[command(name = "internal-apply-windows", hide = true)]
    InternalApplyWindows {
        version: String,
        sha256: String,
        setup: String,
        dir: String,
    },
    /// Show whether the daemon is up, and what it is serving.
    Status,
    /// List managed MCP servers and their state.
    List,
    /// Print a managed server's logs.
    Logs {
        /// Server id, as shown by `hypergate list`.
        id: String,
    },
    /// Browse the curated catalog of servers you can add in one step.
    Catalog {
        /// Only show entries matching this text.
        filter: Option<String>,
    },
    /// Search the official MCP registry for servers to add.
    Search {
        /// What to search for.
        query: String,
    },
    /// Add an app by name, a registry server by id, or your own server.
    Add {
        /// App name (e.g. Neon), catalog id, or custom server id.
        target: String,
        /// Prefer MCP by default. Select cli to preview a curated installer.
        #[arg(long, value_parser = ["mcp", "cli"], ignore_case = true)]
        connector: Option<String>,
        /// Execute the curated CLI installer instead of previewing it.
        #[arg(long, alias = "yes")]
        run: bool,
        /// Override the server id.
        #[arg(long)]
        id: Option<String>,
        /// Display name.
        #[arg(long)]
        name: Option<String>,
        /// Pick a connection method from a grouped catalog entry.
        #[arg(long)]
        connection: Option<String>,
        /// Launch command, for a server you're defining yourself.
        #[arg(long)]
        command: Option<String>,
        /// An argument for the launch command. Repeat for each one, in order.
        #[arg(long = "arg")]
        args: Vec<String>,
        /// Non-secret environment variable, `KEY=VALUE`. Repeatable.
        #[arg(long = "env")]
        env: Vec<String>,
        /// Secret injected at launch only, `KEY=VALUE`. Repeatable, never logged.
        #[arg(long = "secret")]
        secrets: Vec<String>,
        /// Isolation: process (default), docker, or remote.
        #[arg(long)]
        runtime: Option<String>,
        /// Container image, for the docker runtime.
        #[arg(long)]
        image: Option<String>,
        /// Endpoint, for the remote runtime.
        #[arg(long)]
        url: Option<String>,
        /// Working directory for the launched process.
        #[arg(long)]
        cwd: Option<String>,
        /// Add it without starting it.
        #[arg(long = "no-start")]
        no_start: bool,
    },
    /// Remove a managed server.
    #[command(alias = "remove")]
    Rm {
        /// Server id, as shown by `hypergate list`.
        id: String,
    },
    /// Start, stop or restart one managed server.
    Server {
        #[command(subcommand)]
        action: ServerAction,
    },
    /// List the tools the gateway exposes to connected agents.
    Tools {
        /// Only show tools from this server.
        #[arg(long)]
        server: Option<String>,
    },
    /// Call a tool through the gateway, exactly as an agent would.
    Call {
        /// Namespaced tool name, e.g. `nekko-agent__nekko-agent_status`.
        tool: String,
        /// Arguments as a JSON object.
        args: Option<String>,
        /// Single argument as `key=value`. Repeatable; merged over the JSON.
        #[arg(long = "arg")]
        pairs: Vec<String>,
    },
    /// Open the manager UI in the default browser.
    Open,
    /// Print the gateway endpoint and token for pasting into an agent harness.
    Gateway {
        /// Print only the bearer token.
        #[arg(long)]
        token_only: bool,
    },
    /// Manage scoped credentials for connected agents.
    Agent {
        #[command(subcommand)]
        action: AgentAction,
    },
    /// Connect an agent to an installed harness.
    Connect {
        /// Harness target to connect.
        target: String,
        #[arg(long)]
        agent: Option<String>,
    },
    /// List harnesses detected on this machine.
    Targets,
    /// Inspect and install curated command-line tools.
    Cli {
        #[command(subcommand)]
        action: CliAction,
    },
    /// Show local gateway usage analytics.
    Usage,
    /// Report production readiness and local configuration.
    Doctor,
    /// Print one agent's auth headers as JSON, for a client's headers helper.
    #[command(name = "mcp-headers")]
    McpHeaders {
        /// The agent: its id, its name, or the id it used to have.
        agent: String,
        /// Create the agent if this machine has no match yet.
        #[arg(long)]
        create: bool,
    },
    /// Write the Hypergate mark to a file, for packaging.
    Icon {
        /// Where to write it. `.ico` or `.svg`, chosen by the extension.
        out: String,
    },
    /// Create or remove the desktop and Start Menu launchers.
    Shortcut {
        #[command(subcommand)]
        action: ShortcutAction,
    },
    /// Manage the login item that starts the tray agent.
    Autostart {
        #[command(subcommand)]
        action: AutostartAction,
    },
    /// Tell agent harnesses about Hypergate in their global instruction files.
    ///
    /// Adds a short, marker-delimited block to `~/.claude/CLAUDE.md`,
    /// `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md` and the like: keys come from
    /// the vault through `hypergate run`, and a missing key, CLI or server is
    /// requested rather than worked around. Nothing outside the markers changes.
    Instructions {
        #[command(subcommand)]
        action: InstructionsAction,
    },
    /// Manage the credential vault: API keys and tokens for CLIs and MCP servers.
    Cred {
        #[command(subcommand)]
        action: CredAction,
    },
    /// Credential lockdown: agents never receive a key's value.
    ///
    /// On, `hypergate run` is the only way a key reaches a command, and only a
    /// program the key is bound to (never a shell, an interpreter, or a
    /// subcommand that prints tokens). Turning it off asks the OS to confirm
    /// it is you.
    Lockdown {
        #[command(subcommand)]
        action: LockdownAction,
    },
    /// Ask the person to sign a CLI in through Hypergate (npm, github).
    ///
    /// For an agent that needs `npm login` or `gh auth login`: Hypergate opens
    /// its window with a prompt, the person signs in there with their own
    /// passkey, and the session goes into the vault for that agent instead of
    /// into ~/.npmrc. Then run the command with `hypergate run --agent ...`.
    Login {
        /// npm or github.
        service: String,
        /// The agent that needs the sign-in (its id or name).
        #[arg(long)]
        agent: String,
        /// GitHub credential profile, e.g. personal or work.
        #[arg(long)]
        profile: Option<String>,
        /// One short line on what it is for, shown in the prompt.
        #[arg(long)]
        reason: Option<String>,
    },
    /// Run a command with stored credentials injected into its environment.
    ///
    /// The values ride only in the child's env, never on the command line and
    /// never printed — so `hypergate run -- flyctl deploy` works without a
    /// `flyctl auth login`, using the Fly token in the vault.
    ///
    /// When something asked for with `--with` is not set up (or its sign-in is
    /// gone) this exits 78, when it exists but the agent may not use it, 77; the
    /// last line on stderr is then `hypergate: needs-setup id=<id> name="<name>"`
    /// or `hypergate: needs-access id=<id> name="<name>"`. Any other exit code is
    /// the command's own.
    Run {
        /// Resolve under this agent's allow-list, and attribute the fetch to it.
        #[arg(long)]
        agent: Option<String>,
        /// Inject only this credential id. Repeatable; default is every allowed one.
        #[arg(long = "with")]
        with: Vec<String>,
        /// Use this profile's credentials instead of the folder's (see `hypergate profile`).
        #[arg(long)]
        profile: Option<String>,
        /// Give npm publish/trust a local terminal for maintainer approval (one npm session only).
        #[arg(long)]
        npm_approval: bool,
        /// Run nothing and inject nothing: say whether `--with` would be allowed.
        /// Exits 0 (yes), 77 (not allowed) or 78 (not set up or signed out), and
        /// prints no value.
        #[arg(long)]
        check: bool,
        /// The command to run, after `--`.
        #[arg(last = true, required_unless_present = "check")]
        argv: Vec<String>,
    },
    /// Profiles: which account's credentials a folder gets.
    ///
    /// Label credentials with `cred profile <id> <name>`, then add a rule
    /// mapping a folder or a git remote to that name. `hypergate run` picks the
    /// profile from where it runs; unlabelled credentials apply everywhere.
    Profile {
        #[command(subcommand)]
        action: ProfileAction,
    },
    /// Ask the OS to confirm it is you, for the vault's reveal door.
    ///
    /// Exits 0 when the person at the keyboard proved themselves, 1 when they
    /// did not, and 3 when this machine has no way to ask. The daemon reads
    /// those codes; nothing here ever falls back to a weaker check.
    Authorize {
        /// What the prompt says this is for.
        #[arg(long, default_value = "confirm this action")]
        reason: String,
        /// Print which prompt this machine can show, and exit without asking.
        #[arg(long)]
        check: bool,
    },
    /// Show one OS notification (used by the daemon's watcher).
    ///
    /// Exits 0 when shown, 1 when the platform's mechanism failed, and 3 when
    /// this machine has no way to show one.
    Notify {
        #[arg(long)]
        title: String,
        #[arg(long, default_value = "")]
        body: String,
    },
    /// Read and write Hypergate's secrets in the OS keychain.
    Secret {
        #[command(subcommand)]
        action: SecretAction,
    },
    /// Apply OS resource limits, then run a command (used by the supervisor).
    #[command(name = "sandbox-exec")]
    SandboxExec {
        /// Memory ceiling in MB (Windows Job Object limit / POSIX RLIMIT_AS).
        #[arg(long)]
        mem: Option<u64>,
        /// CPU ceiling as a percentage of the machine (Windows only).
        #[arg(long)]
        cpu: Option<u8>,
        /// Maximum open file descriptors (POSIX only).
        #[arg(long)]
        nofile: Option<u64>,
        /// Fail rather than warn when a requested limit cannot be applied here.
        #[arg(long)]
        strict: bool,
        /// The command to run, after `--`.
        #[arg(last = true, required = true)]
        argv: Vec<String>,
    },
}

#[derive(Clone, Subcommand)]
enum AgentAction {
    Ls,
    Add {
        name: String,
        #[arg(long = "server")]
        servers: Vec<String>,
        #[arg(long)]
        target: Option<String>,
    },
    Rm {
        id: String,
    },
    Allow {
        id: String,
        server: String,
    },
    Deny {
        id: String,
        server: String,
    },
    Rename {
        id: String,
        name: String,
    },
    Token {
        id: String,
    },
    Rotate {
        id: String,
    },
}

#[derive(Clone, Subcommand)]
enum CliAction {
    Ls,
    Search {
        query: String,
    },
    Check {
        command: String,
    },
    Install {
        id: String,
        #[arg(long)]
        run: bool,
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Clone, Subcommand)]
enum ServerAction {
    /// Start a managed server.
    Start { id: String },
    /// Stop a managed server.
    Stop { id: String },
    /// Restart a managed server.
    Restart { id: String },
}

#[derive(Clone, Subcommand)]
enum ShortcutAction {
    /// Add the launchers (Start Menu, .app bundle, or XDG desktop entry).
    Install {
        /// Also put an icon on the desktop (Windows only).
        #[arg(long)]
        desktop: bool,
    },
    /// Remove them again.
    Uninstall,
    /// Show which launchers exist.
    Status,
}

#[derive(Clone, Subcommand)]
enum AutostartAction {
    /// Enable the login item.
    On,
    /// Disable the login item.
    Off,
    /// Report whether the login item is present.
    Status,
}

#[derive(Clone, Subcommand)]
enum CredAction {
    /// List stored credentials: metadata and masked hints, never values.
    Ls,
    /// Add a credential, or replace one's value (asked for with hidden input).
    ///
    /// At a terminal it asks for the value with no echo; a piped value
    /// (`pbpaste | hypergate cred set fly`) works too. Never on the command
    /// line, which every process on the machine can read.
    ///
    /// KEY is an existing credential id to replace in place (see `cred update`),
    /// a guide service (`fly`, `github`, …) to create from its guide, or a name
    /// for a new credential.
    Set {
        key: String,
        /// Env var for a new custom credential (e.g. STRIPE_API_KEY).
        #[arg(long)]
        env: Option<String>,
        /// Label it with the account it belongs to (`nekko-labs`, `personal`).
        #[arg(long)]
        profile: Option<String>,
    },
    /// Replace an existing credential's value (same id, grants and references).
    ///
    /// Asks for the new value with hidden input, or reads it piped in. Servers
    /// using it restart onto the new value. Refuses an id that does not exist,
    /// so a typo never creates a second credential.
    #[command(visible_alias = "roll")]
    Update { id: String },
    /// Label a credential with the account (profile) it belongs to.
    ///
    /// `hypergate run` then picks it in folders whose profile rule names that
    /// account, and leaves it out elsewhere. Unlabelled credentials apply in
    /// every folder.
    /// With no profile and no flag, prints the current label.
    Profile {
        id: String,
        /// Profile name, e.g. `nekko-labs`.
        profile: Option<String>,
        /// Clear the label: the credential is shared by every profile again.
        #[arg(long, conflicts_with = "profile")]
        none: bool,
    },
    /// Delete a credential everywhere: value, agent grants, server references.
    Rm { id: String },
    /// Where credentials come from: each service's create link or command.
    Guide {
        /// One service (`fly`, `github`, …); omit to list them all.
        service: Option<String>,
    },
    /// Allow one agent to fetch one credential.
    Allow { agent: String, id: String },
    /// Revoke one agent's access to one credential.
    Deny { agent: String, id: String },
    /// Bind a credential to the programs `hypergate run` may inject it into.
    ///
    /// With no programs and no flag, prints the current binding. Under
    /// lockdown, changing it asks the OS to confirm it is you.
    Programs {
        id: String,
        /// Program names, e.g. `gh git`. Replaces the current binding.
        programs: Vec<String>,
        /// Restore the default: the CLIs the credential's guide names.
        #[arg(long, conflicts_with = "programs")]
        default: bool,
        /// Bind to no program at all (it can then only reach managed servers).
        #[arg(long, conflicts_with_all = ["programs", "default"])]
        none: bool,
    },
    /// Sign in with your GitHub account: one token for every org you can already see.
    ///
    /// Runs your installed `gh` against a throwaway config folder, shows the
    /// one-time code, opens github.com/login/device, and keeps the token in the
    /// vault only (never gh's keyring or config). GitHub lists it under the
    /// GitHub CLI OAuth app. Replaces the stored GitHub credential's value when
    /// there is one, so agent grants and server references carry over.
    GithubLogin {
        /// Replace this credential's value instead of the stored GitHub one.
        #[arg(long, conflicts_with = "new")]
        into: Option<String>,
        /// Store a new credential even when a GitHub one exists.
        #[arg(long)]
        new: bool,
        /// Stop a sign-in that is waiting for its code.
        #[arg(long, conflicts_with_all = ["into", "new"])]
        cancel: bool,
    },
    /// Find logins tools keep outside the vault (rc files, CLI configs, keyrings).
    ///
    /// Lists what it finds, masked. `--import <id>` moves one into the vault
    /// and takes it out at the source (after a backup); `--all` does that for
    /// every finding Hypergate can remove.
    Sweep {
        #[arg(long, conflicts_with = "all")]
        import: Option<String>,
        #[arg(long)]
        all: bool,
    },
}

#[derive(Clone, Subcommand)]
enum ProfileAction {
    /// Profiles, their credentials, the rules, and which one applies here.
    Ls,
    /// Map a folder or git remote to a profile, or remove that mapping.
    ///
    /// PATTERN is a path (`.`, `~/code/acme`), matching that folder and below,
    /// or a git remote prefix (`github.com/nekko-labs`), matching every repo
    /// whose `origin` is under it. A path rule beats a remote rule.
    Rule {
        pattern: String,
        /// The profile to use there.
        #[arg(required_unless_present = "rm")]
        profile: Option<String>,
        /// Remove the rule for PATTERN.
        #[arg(long, conflicts_with = "profile")]
        rm: bool,
    },
}

#[derive(Clone, Subcommand)]
enum LockdownAction {
    /// Turn credential lockdown on.
    On,
    /// Turn credential lockdown off (asks the OS to confirm it is you).
    Off,
    /// Show whether lockdown is on and whether this machine can confirm it is you.
    Status,
}

#[derive(Clone, Subcommand)]
enum InstructionsAction {
    /// Which harnesses were found, and whether each has the current block.
    Status,
    /// Add (or update) the block for one harness, or every detected one.
    Install {
        /// Harness id from `status` (`claude-code`, `codex`, `gemini`, ...).
        harness: Option<String>,
        /// Every harness detected on this machine.
        #[arg(long)]
        all: bool,
    },
    /// Take the block out again, leaving the rest of each file untouched.
    #[command(alias = "rm")]
    Remove {
        /// Harness id from `status`.
        harness: Option<String>,
        /// Every harness that has the block.
        #[arg(long)]
        all: bool,
    },
}

#[derive(Clone, Subcommand)]
enum SecretAction {
    /// Print a secret's value to stdout.
    Get { key: String },
    /// Store a secret, read from stdin (never argv, which is world-readable).
    Set { key: String },
    /// Delete a secret.
    Delete { key: String },
    /// Report whether a usable keychain exists on this machine.
    Check,
}

fn main() -> ExitCode {
    logging::init();
    let cli = Cli::parse();
    match dispatch(cli.command, cli.json) {
        Ok(code) => code,
        Err(e) => {
            if cli.json {
                println!(
                    "{}",
                    serde_json::to_string(&json!({ "ok": false, "error": e })).unwrap()
                );
            } else {
                crate::diagnostic!("hypergate: {e}");
            }
            ExitCode::FAILURE
        }
    }
}

fn envelope(data: Value) -> Value {
    json!({ "ok": true, "data": data })
}

fn dispatch_json(command: &Command) -> Result<ExitCode, String> {
    let data = match command {
        Command::Status => match api::health() {
            Ok(h) => {
                json!({ "running": true, "version": h.version, "servers": h.servers, "port": crate::paths::port() })
            }
            Err(e) => json!({ "running": false, "error": e }),
        },
        Command::List => serde_json::to_value(api::servers()?).map_err(|e| e.to_string())?,
        Command::Logs { id } => api::logs_value(id)?,
        Command::Catalog { filter } => {
            let needle = filter.as_deref().map(str::to_lowercase);
            let entries: Vec<_> = api::registry()?
                .into_iter()
                .filter(|e| match &needle {
                    Some(n) => {
                        e.id.to_lowercase().contains(n)
                            || e.name.to_lowercase().contains(n)
                            || e.description.to_lowercase().contains(n)
                    }
                    None => true,
                })
                .collect();
            serde_json::to_value(entries).map_err(|e| e.to_string())?
        }
        Command::Search { query } => serde_json::to_value(api::search_registry(query)?).map_err(|e| e.to_string())?,
        Command::Tools { server } => {
            let result = api::mcp("tools/list", json!({}))?;
            if let Some(s) = server {
                let prefix = format!("{s}__");
                json!(
                    result
                        .get("tools")
                        .and_then(Value::as_array)
                        .map(|all| all
                            .iter()
                            .filter(|t| t
                                .get("name")
                                .and_then(Value::as_str)
                                .is_some_and(|n| n.starts_with(&prefix)))
                            .cloned()
                            .collect::<Vec<_>>())
                        .unwrap_or_default()
                )
            } else {
                result
            }
        }
        Command::Call { tool, args, pairs } => {
            let arguments = commands::parse_tool_args(args.as_deref(), pairs)?;
            api::mcp("tools/call", json!({ "name": tool, "arguments": arguments }))?
        }
        Command::Gateway { .. } => serde_json::to_value(api::gateway()?).map_err(|e| e.to_string())?,
        Command::Usage => api::analytics_value()?,
        Command::Doctor => commands::doctor_json()?,
        Command::Targets => api::connect_targets()?,
        Command::Agent { action } => match action {
            AgentAction::Ls => api::agents()?,
            AgentAction::Add { name, servers, target } => api::add_agent(name, servers, target.as_deref())?,
            AgentAction::Rm { id } => {
                api::remove_agent(id)?;
                json!({ "id": id, "removed": true })
            }
            AgentAction::Allow { id, server } => api::set_agent_server(id, server, true)?,
            AgentAction::Deny { id, server } => api::set_agent_server(id, server, false)?,
            AgentAction::Rename { id, name } => api::rename_agent(id, name).map_err(|e| {
                if e.contains("official agent") {
                    "cannot rename official agent".to_string()
                } else {
                    e
                }
            })?,
            AgentAction::Token { id } => commands::agent_token(id)?,
            AgentAction::Rotate { id } => api::rotate_agent(id)?,
        },
        Command::Connect { target, agent } => {
            let id = match agent {
                Some(id) => id.clone(),
                None => api::resolve_client(target, true)?.id,
            };
            api::connect_agent(&id, target)?
        }
        Command::Cli { action } => commands::cli_json(action)?,
        Command::Cred { action } => commands::cred_json(action)?,
        Command::Login {
            service,
            agent,
            reason,
            profile,
        } => api::file_login(service, agent, reason.as_deref(), profile.as_deref())?,
        Command::Lockdown { action } => commands::lockdown_json(action)?,
        Command::Profile { action } => commands::profile_json(action)?,
        Command::Instructions { action } => match action {
            InstructionsAction::Status => api::instructions_status()?,
            InstructionsAction::Install { harness, all } => {
                commands::instructions_write_json(&commands::instructions_target(harness.as_deref(), *all)?, false)?
            }
            InstructionsAction::Remove { harness, all } => {
                commands::instructions_write_json(&commands::instructions_target(harness.as_deref(), *all)?, true)?
            }
        },
        Command::Start {
            no_open,
            no_shortcut,
            desktop,
        } => commands::start_json(!no_open, !no_shortcut, *desktop)?,
        Command::Stop => {
            let stopped = daemon::stop()?;
            json!({ "stopped": stopped, "running": api::is_up() })
        }
        Command::Restart => commands::restart_json()?,
        Command::Update { apply } => {
            if *apply {
                update::apply()?;
                json!({ "applied": true })
            } else {
                serde_json::to_value(api::update_check()?).map_err(|e| e.to_string())?
            }
        }
        Command::Add { .. }
        | Command::Rm { .. }
        | Command::Server { .. }
        | Command::McpHeaders { .. }
        | Command::Secret { .. }
        | Command::Shortcut { .. }
        | Command::Autostart { .. } => commands::management_json(command)?,
        _ => return Err("this command does not support --json".into()),
    };
    let failed_call =
        matches!(command, Command::Call { .. }) && data.get("isError").and_then(Value::as_bool).unwrap_or(false);
    let doctor_failed = matches!(command, Command::Doctor) && data["problems"].as_bool().unwrap_or(false);
    // A write that could not change a file exits 1, like the human path does.
    let instructions_failed = matches!(
        command,
        Command::Instructions {
            action: InstructionsAction::Install { .. } | InstructionsAction::Remove { .. }
        }
    ) && data["ok"].as_bool() == Some(false);
    println!("{}", serde_json::to_string(&envelope(data)).map_err(|e| e.to_string())?);
    Ok(if failed_call || doctor_failed || instructions_failed {
        ExitCode::from(1)
    } else {
        ExitCode::SUCCESS
    })
}

fn dispatch(command: Command, json_mode: bool) -> Result<ExitCode, String> {
    if json_mode {
        return dispatch_json(&command);
    }
    match command {
        // The same resident agent either way; `app` also opens the manager
        // window up front, while `tray` stays headless (it's what the login
        // item runs, and a window at every login would be noise).
        Command::App => {
            tray::run(true)?;
            Ok(ExitCode::SUCCESS)
        }
        Command::Tray => {
            tray::run(false)?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Start {
            no_open,
            no_shortcut,
            desktop,
        } => {
            commands::start(&commands::StartOptions {
                open: !no_open,
                shortcut: !no_shortcut,
                desktop,
            })?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Stop => {
            if daemon::stop()? {
                println!("Daemon stopped");
                Ok(ExitCode::SUCCESS)
            } else if api::is_up() {
                Err("a daemon is running but this shell did not start it; stop it where it was started".into())
            } else {
                println!("No daemon running");
                Ok(ExitCode::SUCCESS)
            }
        }

        Command::Restart => {
            let _ = daemon::stop();
            let _ = secrets::adopt_gateway_token();
            let pid = daemon::spawn_detached()?;
            if daemon::wait_until_up(Duration::from_secs(20)) {
                println!("Daemon restarted (pid {pid})");
                Ok(ExitCode::SUCCESS)
            } else {
                Err(format!("daemon (pid {pid}) did not answer /health within 20s"))
            }
        }

        Command::Update { apply } => {
            if apply {
                update::apply()?;
            } else {
                update::show()?;
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::InternalApplyMacos {
            version,
            sha256,
            dmg,
            app,
        } => {
            update::apply_macos_detached(&version, &sha256, &dmg, &app)?;
            Ok(ExitCode::SUCCESS)
        }
        Command::GitCredential { op } => {
            git_credential::run(&op)?;
            Ok(ExitCode::SUCCESS)
        }
        Command::InternalApplyWindows {
            version,
            sha256,
            setup,
            dir,
        } => {
            update::apply_windows_detached(&version, &sha256, &setup, &dir)?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Status => match api::health() {
            Ok(h) => {
                println!("Daemon    running (v{}) at {}", h.version, paths::base_url());
                println!("Servers   {}", h.servers);
                if let Ok(a) = api::analytics() {
                    println!("Usage     {} call(s), {} error(s)", a.total_calls, a.total_errors);
                }
                println!(
                    "Keychain  {}",
                    if secrets::available() {
                        "available"
                    } else {
                        "unavailable (file fallback)"
                    }
                );
                println!(
                    "Autostart {}",
                    if !autostart::is_supported() {
                        "unsupported on this platform"
                    } else if autostart::is_enabled() {
                        "enabled"
                    } else {
                        "disabled"
                    }
                );
                // From the daemon's cache, so `status` stays a local question.
                // Stated either way: "how do I update this" should be
                // answerable without knowing that `hypergate update` exists.
                if let Ok(info) = api::update() {
                    match info.latest.as_deref() {
                        Some(latest) if info.update_available => {
                            println!("Update    v{latest} available — run `hypergate update --apply`");
                        }
                        Some(_) => println!("Update    up to date ({} channel)", info.channel),
                        None => println!("Update    run `hypergate update` to check"),
                    }
                }
                Ok(ExitCode::SUCCESS)
            }
            Err(e) => {
                println!("Daemon    not running ({e})");
                // Not an error: "is it up?" answered honestly is a successful query.
                Ok(ExitCode::SUCCESS)
            }
        },

        Command::List => {
            let servers = api::servers()?;
            if servers.is_empty() {
                println!("No managed servers yet. Add one in the manager UI: {}", api::ui_url());
                return Ok(ExitCode::SUCCESS);
            }
            let id_w = servers.iter().map(|s| s.id.len()).max().unwrap_or(2).max(2);
            let name_w = servers.iter().map(|s| s.name.len()).max().unwrap_or(4).max(4);
            println!(
                "{:<id_w$}  {:<name_w$}  {:<11}  {:<8}  TOOLS",
                "ID",
                "NAME",
                "STATE",
                "RUNTIME",
                id_w = id_w,
                name_w = name_w
            );
            for s in &servers {
                println!(
                    "{:<id_w$}  {:<name_w$}  {:<11}  {:<8}  {}{}",
                    s.id,
                    s.name,
                    s.state,
                    s.runtime,
                    s.tools.len(),
                    s.error.as_deref().map(|e| format!("  ({e})")).unwrap_or_default(),
                    id_w = id_w,
                    name_w = name_w
                );
            }
            Ok(ExitCode::SUCCESS)
        }

        Command::Logs { id } => {
            let logs = api::logs(&id)?;
            if logs.logs.is_empty() {
                println!("(no logs for {id})");
            }
            for line in logs.logs {
                println!("{line}");
            }
            Ok(ExitCode::SUCCESS)
        }

        Command::Catalog { filter } => {
            commands::catalog(filter.as_deref())?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Search { query } => {
            commands::search(&query)?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Add {
            target,
            connector,
            run,
            id,
            name,
            connection,
            command,
            args,
            env,
            secrets,
            runtime,
            image,
            url,
            cwd,
            no_start,
        } => commands::add(
            &target,
            connector.as_deref(),
            run,
            &commands::AddOptions {
                id,
                name,
                connection,
                command,
                args,
                env,
                secrets,
                runtime,
                image,
                url,
                cwd,
                start: !no_start,
            },
        ),

        Command::Rm { id } => {
            commands::remove(&id)?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Server { action } => {
            let (id, verb) = match &action {
                ServerAction::Start { id } => (id.clone(), "started"),
                ServerAction::Stop { id } => (id.clone(), "stopped"),
                ServerAction::Restart { id } => (id.clone(), "restarted"),
            };
            match action {
                ServerAction::Start { id } => api::start_server(&id)?,
                ServerAction::Stop { id } => api::stop_server(&id)?,
                ServerAction::Restart { id } => api::restart_server(&id)?,
            }
            println!("{id} {verb}");
            Ok(ExitCode::SUCCESS)
        }

        Command::Tools { server } => {
            commands::tools(server.as_deref())?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Call { tool, args, pairs } => {
            let ok = commands::call(&tool, args.as_deref(), &pairs)?;
            // A tool that reported an error must not exit 0, or a script can't tell.
            Ok(if ok { ExitCode::SUCCESS } else { ExitCode::from(1) })
        }

        Command::Agent { action } => match action {
            AgentAction::Ls => commands::agents_human(),
            AgentAction::Add { name, servers, target } => {
                let v = api::add_agent(&name, &servers, target.as_deref())?;
                println!("Added agent {}", v.get("id").and_then(Value::as_str).unwrap_or(&name));
                Ok(ExitCode::SUCCESS)
            }
            AgentAction::Rm { id } => {
                api::remove_agent(&id)?;
                println!("Removed agent {id}");
                Ok(ExitCode::SUCCESS)
            }
            AgentAction::Allow { id, server } => {
                api::set_agent_server(&id, &server, true)?;
                println!("Allowed {server} for {id}");
                Ok(ExitCode::SUCCESS)
            }
            AgentAction::Deny { id, server } => {
                api::set_agent_server(&id, &server, false)?;
                println!("Denied {server} for {id}");
                Ok(ExitCode::SUCCESS)
            }
            AgentAction::Rename { id, name } => {
                api::rename_agent(&id, &name).map_err(|e| {
                    if e.contains("official agent") {
                        "cannot rename an official catalog agent".to_string()
                    } else {
                        e
                    }
                })?;
                println!("Renamed agent {id}");
                Ok(ExitCode::SUCCESS)
            }
            AgentAction::Token { id } => {
                let token = commands::agent_token(&id)?;
                print!("{}", token.as_str().ok_or("agent token response was not a string")?);
                Ok(ExitCode::SUCCESS)
            }
            AgentAction::Rotate { id } => {
                let v = api::rotate_agent(&id)?;
                println!("Rotated agent {}", v.get("id").and_then(Value::as_str).unwrap_or(&id));
                Ok(ExitCode::SUCCESS)
            }
        },

        Command::Targets => commands::targets_human(),
        Command::Connect { target, agent } => {
            let id = match agent {
                Some(id) => id,
                None => api::resolve_client(&target, true)?.id,
            };
            match api::connect_agent(&id, &target) {
                Ok(v) => {
                    println!("{}", v.get("output").and_then(Value::as_str).unwrap_or(""));
                    println!("Command: {}", v.get("command").and_then(Value::as_str).unwrap_or(""));
                    Ok(ExitCode::SUCCESS)
                }
                Err(e) if e.contains(" failed (400)") => {
                    let info = api::agent_connect_info(&id)?;
                    let snippet = info
                        .get("targets")
                        .and_then(Value::as_array)
                        .and_then(|a| {
                            a.iter()
                                .find(|v| v.get("id").and_then(Value::as_str) == Some(target.as_str()))
                        })
                        .and_then(|v| v.get("snippet"))
                        .and_then(Value::as_str);
                    if let Some(s) = snippet {
                        println!("{s}");
                        Ok(ExitCode::SUCCESS)
                    } else {
                        Err(format!("target `{target}` is not runnable"))
                    }
                }
                Err(e) => Err(e),
            }
        }

        Command::Cli { action } => match action {
            CliAction::Ls => commands::cli_ls_human(),
            CliAction::Search { query } => commands::cli_search_human(&query),
            CliAction::Check { command } => commands::cli_check_human(&command),
            CliAction::Install { id, run, yes } => commands::cli_install_human(&id, run || yes),
        },

        Command::Cred { action } => match action {
            CredAction::Ls => commands::cred_ls_human(),
            CredAction::Set { key, env, profile } => {
                commands::cred_set(&key, env.as_deref(), profile.as_deref(), false)
            }
            CredAction::Update { id } => commands::cred_set(&id, None, None, true),
            CredAction::Profile { id, profile, none } => commands::cred_profile_human(&id, profile.as_deref(), none),
            CredAction::Rm { id } => {
                let v = api::delete_credential(&id)?;
                let servers = v.get("servers").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
                let agents = v.get("agents").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
                println!("Deleted {id} (cleared {servers} server ref(s), {agents} agent grant(s))");
                Ok(ExitCode::SUCCESS)
            }
            CredAction::Guide { service } => commands::cred_guide_human(service.as_deref()),
            CredAction::Allow { agent, id } => {
                api::set_agent_credential(&agent, &id, true)?;
                println!("Allowed {id} for {agent}");
                Ok(ExitCode::SUCCESS)
            }
            CredAction::Deny { agent, id } => {
                api::set_agent_credential(&agent, &id, false)?;
                println!("Denied {id} for {agent}");
                Ok(ExitCode::SUCCESS)
            }
            CredAction::Programs {
                id,
                programs,
                default,
                none,
            } => commands::cred_programs_human(&id, &programs, default, none),
            CredAction::Sweep { import, all } => commands::cred_sweep_human(import.as_deref(), all),
            CredAction::GithubLogin { into, new, cancel } => {
                commands::cred_github_login_human(into.as_deref(), new, cancel)
            }
        },

        Command::Lockdown { action } => commands::lockdown_human(&action),
        Command::Instructions { action } => match action {
            InstructionsAction::Status => commands::instructions_status_human(),
            InstructionsAction::Install { harness, all } => {
                commands::instructions_write_human(harness.as_deref(), all, false)
            }
            InstructionsAction::Remove { harness, all } => {
                commands::instructions_write_human(harness.as_deref(), all, true)
            }
        },

        Command::Run {
            agent,
            with,
            profile,
            npm_approval,
            check,
            argv,
        } => commands::run_with_credentials(agent.as_deref(), &with, profile.as_deref(), &argv, npm_approval, check),
        Command::Login {
            service,
            agent,
            reason,
            profile,
        } => {
            let out = api::file_login(&service, &agent, reason.as_deref(), profile.as_deref())?;
            println!("{}", out["message"].as_str().unwrap_or("Sign-in requested."));
            if let Some(url) = out["url"].as_str()
                && out["shown"].as_str() == Some("none")
            {
                println!("Open {url} to sign in.");
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::Profile { action } => commands::profile_human(&action),

        Command::Usage => commands::usage_human(),
        Command::Doctor => {
            let report = commands::doctor_json()?;
            commands::doctor_human(&report)
        }

        Command::Open => {
            open::that_detached(api::ui_url()).map_err(|e| format!("could not open a browser: {e}"))?;
            Ok(ExitCode::SUCCESS)
        }

        Command::Gateway { token_only } => {
            let g = api::gateway()?;
            if token_only {
                println!("{}", g.token);
            } else {
                println!("URL     {}", g.url);
                println!("Token   {}", g.token);
                println!("stdio   {}", g.stdio_command);
                println!("UI      {}", if g.ui_url.is_empty() { api::ui_url() } else { g.ui_url });
            }
            Ok(ExitCode::SUCCESS)
        }

        // stdout is the client's input here: one JSON object and nothing else,
        // which is why this prints the string rather than reporting anything.
        Command::McpHeaders { agent, create } => {
            println!("{}", commands::mcp_headers(&agent, create)?);
            Ok(ExitCode::SUCCESS)
        }

        Command::Icon { out } => {
            // Installers need the mark as a file at build time, and it only
            // exists as code. Extension picks the format so a packaging script
            // reads as what it means.
            let path = std::path::PathBuf::from(&out);
            let bytes = match path
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref()
            {
                Some("ico") => icon::ico_bytes(),
                Some("svg") => icon::svg().into_bytes(),
                _ => return Err(format!("don't know how to write `{out}` (expected .ico or .svg)")),
            };
            if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
                std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
            }
            std::fs::write(&path, bytes).map_err(|e| format!("could not write {out}: {e}"))?;
            println!("Wrote {out}");
            Ok(ExitCode::SUCCESS)
        }

        Command::Shortcut { action } => match action {
            ShortcutAction::Install { desktop } => {
                let made = shortcut::install(desktop)?;
                for path in &made {
                    println!("Created {}", path.display());
                }
                println!(
                    "
Click it to turn Hypergate on. `hypergate autostart on` starts it at login instead."
                );
                if let Some(note) = shortcut::path_notice() {
                    println!("PATH      {note}");
                }
                Ok(ExitCode::SUCCESS)
            }
            ShortcutAction::Uninstall => {
                let removed = shortcut::uninstall()?;
                if removed.is_empty() {
                    println!("No launchers to remove");
                }
                for path in &removed {
                    println!("Removed {}", path.display());
                }
                Ok(ExitCode::SUCCESS)
            }
            ShortcutAction::Status => {
                for entry in shortcut::status()? {
                    println!(
                        "{:<12} {}  {}",
                        entry.label,
                        if entry.exists() { "present" } else { "absent " },
                        entry.path.display()
                    );
                }
                Ok(ExitCode::SUCCESS)
            }
        },

        Command::Autostart { action } => match action {
            AutostartAction::On => {
                autostart::enable()?;
                println!("Hypergate will start at login");
                Ok(ExitCode::SUCCESS)
            }
            AutostartAction::Off => {
                autostart::disable()?;
                println!("Hypergate will no longer start at login");
                Ok(ExitCode::SUCCESS)
            }
            AutostartAction::Status => {
                println!("{}", if autostart::is_enabled() { "enabled" } else { "disabled" });
                Ok(ExitCode::SUCCESS)
            }
        },

        // The vault's reveal door. Prints nothing on success: the exit code is
        // the whole answer, and anything on stdout would invite a caller to
        // parse a message instead of the code.
        Command::Authorize { reason, check } => {
            if check {
                println!("{}", authorize::method().as_str());
                return Ok(ExitCode::SUCCESS);
            }
            let verdict = authorize::authorize(&reason);
            if let authorize::Verdict::Unavailable(detail) = &verdict {
                // stderr, so the daemon can show the user *why* the reveal
                // button is dead without it looking like a value.
                eprintln!("{detail}");
            }
            Ok(ExitCode::from(verdict.exit_code() as u8))
        }

        Command::Notify { title, body } => Ok(ExitCode::from(notify::show(&title, &body) as u8)),

        Command::Secret { action } => match action {
            SecretAction::Get { key } => match secrets::get(&key)? {
                Some(v) => {
                    // No trailing newline: callers (including the daemon) read
                    // this as an exact value.
                    print!("{v}");
                    Ok(ExitCode::SUCCESS)
                }
                // Absent is not a failure; exit 1 lets a caller branch on it.
                None => Ok(ExitCode::from(1)),
            },
            SecretAction::Set { key } => {
                let mut value = String::new();
                std::io::stdin()
                    .read_to_string(&mut value)
                    .map_err(|e| format!("could not read the value from stdin: {e}"))?;
                secrets::set(&key, &value)?;
                Ok(ExitCode::SUCCESS)
            }
            SecretAction::Delete { key } => {
                secrets::delete(&key)?;
                Ok(ExitCode::SUCCESS)
            }
            SecretAction::Check => {
                let ok = secrets::available();
                println!("{}", if ok { "available" } else { "unavailable" });
                Ok(if ok { ExitCode::SUCCESS } else { ExitCode::from(1) })
            }
        },

        Command::SandboxExec {
            mem,
            cpu,
            nofile,
            strict,
            argv,
        } => {
            let (program, args) = argv.split_first().ok_or("sandbox-exec needs a command after `--`")?;
            let code = sandbox::exec(
                program,
                args,
                sandbox::Limits {
                    mem_mb: mem,
                    cpu_pct: cpu,
                    nofile,
                    strict,
                },
            )?;
            // Propagate the child's exit code, so the supervisor sees the truth.
            Ok(ExitCode::from(u8::try_from(code).unwrap_or(1)))
        }
    }
}
