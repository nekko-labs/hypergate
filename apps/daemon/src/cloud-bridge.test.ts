import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridgeEndpoint, startBridge, type BridgeOptions } from './cloud-bridge.js';

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  sent: string[] = [];
  closed = false;
  readyState = 0;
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
    this.readyState = 1;
    this.onopen?.();
  }
  message(frame: unknown) {
    this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
  }
  closeWith(code: number) {
    this.readyState = 3;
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

  it('revoke() sends a revoke frame after hello and says it was sent', () => {
    const { h, ws } = setup();
    ws().open();
    expect(h.revoke('k')).toBe(false);
    expect(ws().sent).toHaveLength(1);
    ws().message({ t: 'hello', email: 'a@b.c' });
    expect(h.revoke('k')).toBe(true);
    expect(JSON.parse(ws().sent[1]!)).toEqual({ t: 'revoke', app: { key: 'k' } });
  });

  it('revoke() while disconnected sends nothing and says so', () => {
    const { h, ws } = setup();
    ws().open();
    ws().message({ t: 'hello', email: 'a@b.c' });
    ws().closeWith(1006);
    expect(h.revoke('k')).toBe(false);
    expect(ws().sent).toHaveLength(1);
  });

  it.each([
    ['null', null],
    ['a number', 7],
    ['revoked without app', { t: 'revoked' }],
    ['revoked with a non-string key', { t: 'revoked', app: { key: 1 } }],
    ['call without fields', { t: 'call' }],
    ['call without app', { ...call, app: undefined }],
    ['call with a non-string body', { ...call, body: 1 }],
    ['call with a non-string id', { ...call, id: 1 }],
    ['call with a numeric protocol', { ...call, protocol: 5 }],
    ['hello with a non-string email', { t: 'hello', email: 5 }],
  ])('drops a malformed frame (%s) and keeps working', async (_name, frame) => {
    const onCall = vi.fn(async () => ({ status: 200, body: 'ok' }));
    const onRevoked = vi.fn();
    const { ws, statuses } = setup({ onCall, onRevoked });
    ws().open();
    expect(() => ws().message(frame)).not.toThrow();
    expect(onCall).not.toHaveBeenCalled();
    expect(onRevoked).not.toHaveBeenCalled();
    expect(statuses.some((s) => s.state === 'connected')).toBe(false);
    ws().message(call);
    await vi.waitFor(() => expect(ws().sent).toHaveLength(2));
    expect(JSON.parse(ws().sent[1]!)).toMatchObject({ t: 'result', id: 'c1', status: 200 });
  });

  it('a call with protocol null or a string is accepted', async () => {
    const onCall = vi.fn(async () => ({ status: 200, body: 'ok' }));
    const { ws } = setup({ onCall });
    ws().open();
    ws().message({ ...call, id: 'a', protocol: '2025-06-18' });
    ws().message({ ...call, id: 'b' });
    await vi.waitFor(() => expect(onCall).toHaveBeenCalledTimes(2));
  });

  it('an onCall that throws synchronously answers status 502', async () => {
    const { ws } = setup({ onCall: () => { throw new Error('boom'); } });
    ws().open();
    expect(() => ws().message(call)).not.toThrow();
    await vi.waitFor(() => expect(ws().sent).toHaveLength(2));
    expect(JSON.parse(ws().sent[1]!).status).toBe(502);
  });

  it('a ping frame is ignored', () => {
    const onCall = vi.fn();
    const { ws, statuses } = setup({ onCall });
    ws().open();
    const before = statuses.length;
    ws().message({ t: 'ping' });
    expect(onCall).not.toHaveBeenCalled();
    expect(statuses).toHaveLength(before);
    expect(ws().sent).toHaveLength(1);
  });

  it('reconnects after 60 s with no message of any kind', () => {
    vi.useFakeTimers();
    const { ws, statuses } = setup({ backoffMs: [1000] });
    ws().open();
    ws().message({ t: 'hello', email: 'a@b.c' });
    vi.advanceTimersByTime(59_000);
    ws().message({ t: 'ping' });
    vi.advanceTimersByTime(59_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(FakeWebSocket.all[0]!.closed).toBe(true);
    expect(statuses.at(-1)).toEqual({ state: 'connecting' });
    vi.advanceTimersByTime(1_000);
    expect(FakeWebSocket.all).toHaveLength(2);
    // The dead socket's late close event does not start a second reconnect.
    FakeWebSocket.all[0]!.closeWith(1006);
    vi.advanceTimersByTime(5_000);
    expect(FakeWebSocket.all).toHaveLength(2);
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
    [4403, "The cloud bridge is in employee preview and isn't available for this account yet."],
    [4409, "Another Mac took over this account's bridge."],
  ])('stops on %i', (code, error) => {
    vi.useFakeTimers();
    const { ws, statuses } = setup();
    ws().closeWith(code);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    expect(statuses.at(-1)).toEqual({ state: 'error', error, code });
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
