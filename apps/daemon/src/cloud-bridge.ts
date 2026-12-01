import type { BridgeFrame, BridgeState } from '@hypergate/shared';

export interface BridgeOptions {
  url: string;
  token: string;
  machine: string;
  onCall: (f: Extract<BridgeFrame, { t: 'call' }>) => Promise<{ status: number; body: string }>;
  onRevoked: (appKey: string) => void;
  /** `code` is the close code that stopped the bridge, on `error`. */
  onStatus: (s: { state: BridgeState; email?: string; error?: string; code?: number }) => void;
  WebSocketImpl?: typeof WebSocket;
  backoffMs?: readonly number[];
}

export interface BridgeHandle {
  /** True when the frame went out on a signed-in socket; false means it was not sent. */
  revoke(appKey: string): boolean;
  close(): void;
}

const BACKOFF = [1000, 2000, 5000, 10000, 30000];
/** The cloud pings every 25 s; this long with nothing at all means the socket is dead (a lost FIN after sleep). */
const SILENCE_MS = 60_000;
const STOP: Record<number, string> = {
  4401: 'Signed out of Nekko Cloud. Sign in again.',
  4403: "The cloud bridge is in employee preview and isn't available for this account yet.",
  4409: "Another Mac took over this account's bridge.",
};
const FAILED_CALL = JSON.stringify({
  jsonrpc: '2.0',
  id: null,
  error: { code: -32603, message: 'Hypergate could not run this call.' },
});

const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function startBridge(o: BridgeOptions): BridgeHandle {
  const WS = o.WebSocketImpl ?? WebSocket;
  const backoff = o.backoffMs ?? BACKOFF;
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;
  /** Set on hello: frames other than auth may go out only then. */
  let ready = false;

  const send = (f: BridgeFrame): boolean => {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(f));
      return true;
    } catch {
      return false; // socket gone; the close handler reconnects
    }
  };

  const retry = () => {
    ready = false;
    clearTimeout(silence);
    o.onStatus({ state: 'connecting' });
    timer = setTimeout(connect, backoff[Math.min(attempt++, backoff.length - 1)]);
  };

  // Every check is here: a frame that throws in the listener would take the whole daemon down.
  const dispatch = (f: unknown) => {
    if (!isObj(f)) return;
    if (f.t === 'hello') {
      if (!isStr(f.email)) return;
      attempt = 0;
      ready = true;
      o.onStatus({ state: 'connected', email: f.email });
    } else if (f.t === 'revoked') {
      if (isObj(f.app) && isStr(f.app.key)) o.onRevoked(f.app.key);
    } else if (f.t === 'call') {
      const { id, app, body, protocol } = f;
      if (!isStr(id) || !isObj(app) || !isStr(app.key) || !isStr(app.name) || !isStr(body)) return;
      if (protocol !== null && !isStr(protocol)) return;
      const call = { t: 'call' as const, id, app: { key: app.key, name: app.name }, protocol, body };
      // Inside then: a synchronous throw from onCall takes the 502 path too.
      Promise.resolve()
        .then(() => o.onCall(call))
        .then(
          (r) => send({ t: 'result', id, status: r.status, body: r.body }),
          () => send({ t: 'result', id, status: 502, body: FAILED_CALL }),
        );
    }
    // `ping` and anything unknown: only the silence timer cares.
  };

  const connect = () => {
    o.onStatus({ state: 'connecting' });
    const sock = new WS(o.url);
    ws = sock;
    const heard = () => {
      clearTimeout(silence);
      silence = setTimeout(() => {
        if (sock !== ws) return;
        ws = undefined; // its late close event is then ignored
        try {
          sock.close();
        } catch {
          /* already closing */
        }
        retry();
      }, SILENCE_MS);
    };
    heard();
    sock.onopen = () => {
      try {
        sock.send(JSON.stringify({ t: 'auth', token: o.token, machine: o.machine } satisfies BridgeFrame));
      } catch {
        /* the close handler reconnects */
      }
    };
    sock.onmessage = (e) => {
      if (sock !== ws) return;
      heard();
      try {
        dispatch(JSON.parse(String(e.data)));
      } catch {
        // not JSON, or a handler threw: drop the frame, keep the socket
      }
    };
    sock.onclose = (e) => {
      if (stopped || sock !== ws) return;
      const error = STOP[e.code];
      if (error) {
        stopped = true;
        ready = false;
        clearTimeout(silence);
        o.onStatus({ state: 'error', error, code: e.code });
        return;
      }
      retry();
    };
  };

  connect();

  return {
    revoke: (appKey) => ready && send({ t: 'revoke', app: { key: appKey } }),
    close() {
      stopped = true;
      ready = false;
      clearTimeout(timer);
      clearTimeout(silence);
      ws?.close();
      o.onStatus({ state: 'off' });
    },
  };
}

/** The MCP URL apps use for this bridge: same host as the socket, `/mcp`, plain http only for a `ws://` bridge. */
export const bridgeEndpoint = (bridgeUrl: string): string =>
  `${bridgeUrl.startsWith('ws://') ? 'http' : 'https'}://${new URL(bridgeUrl).host}/mcp`;
