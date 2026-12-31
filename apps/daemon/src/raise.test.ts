import { describe, expect, it } from 'vitest';
import { raiseManager } from './raise.ts';

describe('raiseManager', () => {
  it('asks the running tray, one port above the daemon, to show the window', async () => {
    const ports: number[] = [];
    const out = await raiseManager({ port: 7777, shellBin: () => '/bin/hypergate', send: async (p) => (ports.push(p), true), spawnApp: () => { throw new Error('not needed'); } });
    expect(out).toBe('window');
    expect(ports).toEqual([7778]);
  });

  it('starts the app when no tray answers, and says when it cannot', async () => {
    const started: string[] = [];
    expect(await raiseManager({ port: 7777, shellBin: () => '/bin/hypergate', send: async () => false, spawnApp: (b) => (started.push(b), true) })).toBe('started');
    expect(started).toEqual(['/bin/hypergate']);
    expect(await raiseManager({ port: 7777, shellBin: () => undefined, send: async () => false })).toBe('none');
  });
});
