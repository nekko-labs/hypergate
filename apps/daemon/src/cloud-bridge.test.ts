import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridgeEndpoint, startBridge, type BridgeOptions } from './cloud-bridge.js';

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  message(frame: unknown) {
    this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
  }
  closeWith(code: number) {
    this.onclose?.({ code });
  }
}

const call = { t: 'call', id: 'c1', app: { key: 'k', name: 'N' }, protocol: null, body: '{"x":1}' };

function setup(over: Partial<BridgeOptions> = {}) {
  FakeWebSocket.all = [];
  const statuses: Array<{ state: string; email?: string; error?: string }> = [];
  const o: BridgeOptions = {
    url: 'wss://cloud.test/bridge',
    token: 'tok',
    machine: 'mac',
    onCall: async () => ({ status: 200, body: 'ok' }),
    onRevoked: () => {},
    onStatus: (s) => statuses.push(s),
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    ...over,
  };
  const h = startBridge(o);
  return { h, ws: () => FakeWebSocket.all[FakeWebSocket.all.length - 1]!, statuses };
}

afterEach(() => vi.useRealTimers());

describe('cloud bridge client', () => {
  it('sends auth first', () => {
    const { ws } = setup();
    ws().open();
    expect(JSON.parse(ws().sent[0]!)).toEqual({ t: 'auth', token: 'tok', machine: 'mac' });
  });

  it('reports connected with the email on hello', () => {
    const { ws, statuses } = setup();
    ws().open();
    ws().message({ t: 'hello', email: 'a@b.c' });
    expect(statuses.at(-1)).toEqual({ state: 'connected', email: 'a@b.c' });
  });

  it('answers a call with its result frame', async () => {
    const { ws } = setup();
    ws().open();
    ws().message(call);
    await vi.waitFor(() => expect(ws().sent).toHaveLength(2));
    expect(JSON.parse(ws().sent[1]!)).toEqual({ t: 'result', id: 'c1', status: 200, body: 'ok' });
  });

  it('a throwing onCall answers status 502', async () => {
    const { ws } = setup({ onCall: async () => { throw new Error('boom'); } });
    ws().open();
    ws().message(call);
    await vi.waitFor(() => expect(ws().sent).toHaveLength(2));
    const r = JSON.parse(ws().sent[1]!);
    expect(r.status).toBe(502);
    expect(JSON.parse(r.body)).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Hypergate could not run this call.' } });
  });

  it('revoked frame calls onRevoked', () => {
    const onRevoked = vi.fn();
    const { ws } = setup({ onRevoked });
    ws().open();
    ws().message({ t: 'revoked', app: { key: 'k' } });
    expect(onRevoked).toHaveBeenCalledWith('k');
  });

  it('ignores frames that do not parse', () => {
    const { ws } = setup();
    ws().open();
    expect(() => ws().message('not json')).not.toThrow();
  });

  it('revoke() sends a revoke frame', () => {
    const { h, ws } = setup();
    ws().open();
    h.revoke('k');
    expect(JSON.parse(ws().sent[1]!)).toEqual({ t: 'revoke', app: { key: 'k' } });
  });

  it('reconnects after 1006 with the first backoff', () => {
    vi.useFakeTimers();
    const { ws } = setup({ backoffMs: [1000, 2000] });
    ws().closeWith(1006);
    expect(FakeWebSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(999);
    expect(FakeWebSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.all).toHaveLength(2);
    ws().closeWith(1006);
    vi.advanceTimersByTime(2000);
    expect(FakeWebSocket.all).toHaveLength(3);
  });

  it.each([
    [4401, 'Signed out of Nekko Cloud. Sign in again.'],
    [4403, "The cloud bridge isn't available for this account yet."],
    [4409, "Another Mac took over this account's bridge."],
  ])('stops on %i', (code, error) => {
    vi.useFakeTimers();
    const { ws, statuses } = setup();
    ws().closeWith(code);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    expect(statuses.at(-1)).toEqual({ state: 'error', error });
  });

  it('close() stops reconnecting', () => {
    vi.useFakeTimers();
    const { h, ws } = setup();
    ws().closeWith(1006);
    h.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
  });
});

describe('bridgeEndpoint', () => {
  it('maps the bridge socket to the MCP URL on the same host', () => {
    expect(bridgeEndpoint('wss://mcp.hypergate.app/v1/hypergate/bridge')).toBe('https://mcp.hypergate.app/mcp');
    expect(bridgeEndpoint('ws://localhost:8787/v1/hypergate/bridge')).toBe('http://localhost:8787/mcp');
  });
});
