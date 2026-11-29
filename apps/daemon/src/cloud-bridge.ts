import type { BridgeFrame, BridgeState } from '@hypergate/shared';

export interface BridgeOptions {
  url: string;
  token: string;
  machine: string;
  onCall: (f: Extract<BridgeFrame, { t: 'call' }>) => Promise<{ status: number; body: string }>;
  onRevoked: (appKey: string) => void;
  onStatus: (s: { state: BridgeState; email?: string; error?: string }) => void;
  WebSocketImpl?: typeof WebSocket;
  backoffMs?: readonly number[];
}

export interface BridgeHandle {
  revoke(appKey: string): void;
  close(): void;
}

const BACKOFF = [1000, 2000, 5000, 10000, 30000];
const STOP: Record<number, string> = {
  4401: 'Signed out of Nekko Cloud. Sign in again.',
  4403: "The cloud bridge isn't available for this account yet.",
  4409: "Another Mac took over this account's bridge.",
};
const FAILED_CALL = JSON.stringify({
  jsonrpc: '2.0',
  id: null,
  error: { code: -32603, message: 'Hypergate could not run this call.' },
});

export function startBridge(o: BridgeOptions): BridgeHandle {
  const WS = o.WebSocketImpl ?? WebSocket;
  const backoff = o.backoffMs ?? BACKOFF;
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;

  const send = (f: BridgeFrame) => {
    try {
      ws?.send(JSON.stringify(f));
    } catch {
      // socket gone; the close handler reconnects
    }
  };

  const connect = () => {
    o.onStatus({ state: 'connecting' });
    const sock = new WS(o.url);
    ws = sock;
    sock.onopen = () => send({ t: 'auth', token: o.token, machine: o.machine });
    sock.onmessage = (e) => {
      let f: BridgeFrame;
      try {
        f = JSON.parse(String(e.data)) as BridgeFrame;
      } catch {
        return;
      }
      if (f.t === 'hello') {
        attempt = 0;
        o.onStatus({ state: 'connected', email: f.email });
      } else if (f.t === 'revoked') {
        o.onRevoked(f.app.key);
      } else if (f.t === 'call') {
        o.onCall(f).then(
          (r) => send({ t: 'result', id: f.id, status: r.status, body: r.body }),
          () => send({ t: 'result', id: f.id, status: 502, body: FAILED_CALL }),
        );
      }
    };
    sock.onclose = (e) => {
      if (stopped || sock !== ws) return;
      const error = STOP[e.code];
      if (error) {
        stopped = true;
        o.onStatus({ state: 'error', error });
        return;
      }
      o.onStatus({ state: 'connecting' });
      timer = setTimeout(connect, backoff[Math.min(attempt++, backoff.length - 1)]);
    };
  };

  connect();

  return {
    revoke: (appKey) => send({ t: 'revoke', app: { key: appKey } }),
    close() {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
      o.onStatus({ state: 'off' });
    },
  };
}

/** The MCP URL apps use for this bridge: same host as the socket, `/mcp`, plain http only for a `ws://` bridge. */
export const bridgeEndpoint = (bridgeUrl: string): string =>
  `${bridgeUrl.startsWith('ws://') ? 'http' : 'https'}://${new URL(bridgeUrl).host}/mcp`;
