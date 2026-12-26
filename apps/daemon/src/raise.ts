import { spawn } from 'node:child_process';
import { connect } from 'node:net';

/**
 * Put the manager window in front of the person, for a prompt only they can
 * answer (a sign-in an agent asked for).
 *
 * The tray holds a loopback single-instance lock one port above the daemon's
 * and reads one verb per connection: `open` shows (or creates) the window and
 * focuses it. That is the same handoff a second `hypergate app` uses, so this
 * asks for nothing a local process could not already do. With no tray running,
 * start the app; with no shell binary at all (headless, containers), say so and
 * let the caller fall back to a notification and the URL.
 */
export type RaiseOutcome = 'window' | 'started' | 'none';

export interface RaiseDeps {
  /** The daemon's port; the tray's lock is the next one up. */
  port: number;
  /** The `hypergate` shell binary, when installed. */
  shellBin: () => string | undefined;
  /** Injected for tests: deliver `open\n` to the tray. */
  send?: (port: number) => Promise<boolean>;
  spawnApp?: (bin: string) => boolean;
}

const sendOpen = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port }, () => {
      socket.end('open\n', () => resolve(true));
    });
    socket.setTimeout(1500, () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(false));
  });

const startApp = (bin: string): boolean => {
  try {
    const child = spawn(bin, ['app'], { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
};

export const raiseManager = async (deps: RaiseDeps): Promise<RaiseOutcome> => {
  // Same contract as HYPERGATE_NO_NOTIFY: a test daemon must not open the developer's real app.
  if (process.env.HYPERGATE_NO_RAISE === '1') return 'none';
  if (await (deps.send ?? sendOpen)(deps.port + 1)) return 'window';
  const bin = deps.shellBin();
  if (bin && (deps.spawnApp ?? startApp)(bin)) return 'started';
  return 'none';
};
