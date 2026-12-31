import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { CliJob, CliJobAction } from '@hypergate/shared';
import { managerInvocation } from './cli-upgrade.ts';

/**
 * Lifecycle commands the daemon runs against CLIs on the user's behalf:
 * install, uninstall, repair, re-authenticate. One class owns the running
 * children and their captured output, so the routes stay thin and the UI can
 * poll a plain JSON snapshot the way it already polls update progress.
 *
 * Safety model, restated where it is enforced:
 * - argv reaches this class already derived from catalog data and validated by
 *   `parseCuratedCommand` (or a curated auth hint); it is never request text.
 * - spawns are shell-free, stdin is closed immediately (a tool that wants a TTY
 *   fails fast with its own message instead of hanging on a prompt nobody can
 *   answer), and a hard timeout plus a kill route bound the damage of a hang.
 * - one job per tool at a time, and a bounded history so memory cannot grow.
 *
 * The single exception to "shell-free" is a curated **vendor install script**,
 * which is a pipeline and so cannot be argv. It arrives here only via
 * `parseCuratedScript`, which requires the string to be byte-identical to a
 * command in Hypergate's own catalog, to match the documented `curl … | sh`
 * grammar, and to fetch over https from an allowlisted vendor host. Everything
 * else about the job (closed stdin, timeout, capture, kill) is unchanged.
 */

const LINE_CAP = 2000;
const HISTORY_CAP = 20;
const TIMEOUT_MS = 15 * 60_000;
const WIN = process.platform === 'win32';

/** Only the already allowlisted PowerShell pipeline. Never hand it to a second shell. */
export function vendorPowerShell(command: string) {
  const match = /^powershell( -ExecutionPolicy ByPass)? -c "([^"\r\n]+)"$/.exec(command);
  if (!match) throw new Error('Invalid curated PowerShell command');
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive',
    ...(match[1] ? ['-ExecutionPolicy', 'ByPass'] : []), '-Command',
    "$ErrorActionPreference = 'Stop'; " + match[2]] };
}

interface JobRecord {
  job: CliJob;
  child?: ReturnType<typeof spawn>;
  timer?: NodeJS.Timeout;
  killed?: boolean;
}

export class CliJobRunner {
  private records = new Map<string, JobRecord>();
  // Plain field, not a parameter property: the daemon runs under
  // `--experimental-strip-types`, which cannot express those.
  private onDone?: (job: CliJob) => void;

  private verify?: (job: CliJob) => Promise<string | undefined>;

  constructor(onDone?: (job: CliJob) => void, verify?: (job: CliJob) => Promise<string | undefined>) {
    this.verify = verify;
    this.onDone = onDone;
  }

  /** The job currently running for a tool, if any. */
  running(cliId: string): CliJob | undefined {
    for (const r of this.records.values()) {
      if (r.job.cliId === cliId && r.job.status === 'running') return snapshot(r.job);
    }
    return undefined;
  }

  get(id: string): CliJob | undefined {
    const r = this.records.get(id);
    return r ? snapshot(r.job) : undefined;
  }

  /** Newest first. */
  list(): CliJob[] {
    return [...this.records.values()]
      .map((r) => snapshot(r.job))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  /**
   * Spawn one lifecycle command. Throws when a job for this tool is already
   * running: the caller turns that into a 409.
   */
  start(opts: { cliId: string; name: string; action: CliJobAction; argv: string[]; command: string; script?: { shell: 'posix' | 'powershell' } }): CliJob {
    if (this.running(opts.cliId)) throw new Error(`a job for ${opts.cliId} is already running`);
    const job: CliJob = {
      id: randomUUID(),
      cliId: opts.cliId,
      name: opts.name,
      action: opts.action,
      command: opts.command,
      status: 'running',
      lines: [],
      startedAt: Date.now(),
    };
    const record: JobRecord = { job };
    this.records.set(job.id, record);
    this.prune();

    const [file, ...args] = opts.argv;
    // A curated vendor script is a pipeline, so it needs an interpreter; every
    // other job is an argv list spawned with no shell at all.
    const resolved = opts.action === 'upgrade' || (!opts.script && /\.(exe|com)$/i.test(file))
      ? managerInvocation(file, args)
      : opts.script
      ? WIN
        ? vendorPowerShell(opts.command)
        : { file: '/bin/sh', args: ['-c', opts.command] }
      : WIN
        ? // Windows package managers are .cmd shims Node refuses to spawn directly.
          { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', file, ...args] }
        : { file, args };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(resolved.file, resolved.args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: 'windowsVerbatimArguments' in resolved && !!resolved.windowsVerbatimArguments,
        env: basename(file ?? '') === 'brew' ? { ...process.env, HOMEBREW_NO_ASK: '1' } : undefined,
      });
    } catch (e) {
      this.finish(record, 'failed', undefined, e instanceof Error ? e.message : String(e));
      return snapshot(job);
    }
    record.child = child;
    record.timer = setTimeout(() => {
      record.killed = true;
      job.error = `still running after ${TIMEOUT_MS / 60_000} minutes; stopped`;
      child.kill();
    }, TIMEOUT_MS);
    record.timer.unref?.();

    const push = (chunk: Buffer | string): void => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        job.lines.push(line);
        if (job.lines.length > LINE_CAP) job.lines.splice(0, job.lines.length - LINE_CAP, '… earlier output dropped …');
      }
    };
    child.stdout?.on('data', push);
    child.stderr?.on('data', push);
    child.on('error', (e) => this.finish(record, 'failed', undefined, e.message));
    child.on('close', async (code) => {
      if (job.status !== 'running') return; // spawn error already finished it
      if (record.killed) this.finish(record, job.error ? 'failed' : 'killed', code ?? undefined, job.error);
      else if (code !== 0) this.finish(record, 'failed', code ?? undefined, 'Command exited with ' + (code ?? 'no status'));
      else if (this.verify && (job.action === 'install' || job.action === 'repair' || job.action === 'upgrade')) {
        clearTimeout(record.timer);
        let problem: string | undefined;
        try { problem = await this.verify(snapshot(job)); }
        catch { problem = 'Could not verify the installation. Check the tool before retrying.'; }
        if (record.killed) this.finish(record, 'killed', code);
        else this.finish(record, problem ? 'failed' : 'succeeded', code, problem);
      } else this.finish(record, 'succeeded', code);
    });
    return snapshot(job);
  }

  /** Stop a running job. True when there was one to stop. */
  kill(id: string): boolean {
    const r = this.records.get(id);
    if (!r || r.job.status !== 'running' || !r.child) return false;
    r.killed = true;
    r.child.kill();
    return true;
  }

  private finish(record: JobRecord, status: CliJob['status'], exitCode?: number, error?: string): void {
    if (record.timer) clearTimeout(record.timer);
    record.job.status = status;
    record.job.exitCode = exitCode;
    if (error) record.job.error = error;
    record.job.endedAt = Date.now();
    this.onDone?.(snapshot(record.job));
  }

  /** Keep finished history bounded; running jobs are never pruned. */
  private prune(): void {
    const finished = [...this.records.values()].filter((r) => r.job.status !== 'running').sort((a, b) => a.job.startedAt - b.job.startedAt);
    while (finished.length > 0 && this.records.size > HISTORY_CAP) {
      const oldest = finished.shift()!;
      this.records.delete(oldest.job.id);
    }
  }
}

const snapshot = (job: CliJob): CliJob => ({ ...job, lines: [...job.lines] });
