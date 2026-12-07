import { useCallback, useEffect, useRef, useState } from 'react';
import type { CliStatus, ServerStatus, ToolUpdatesInfo } from '@hypergate/shared';
import { planUpdates, runUpdateAll, updateProgress, type UpdateItem } from '@hypergate/shared';
import { api } from '../api';

const STATE_PILL: Record<UpdateItem['state'], { cls: string; label: string }> = {
  queued: { cls: 'pill-stopped', label: 'queued' },
  updating: { cls: 'pill-starting', label: 'updating…' },
  done: { cls: 'pill-ready', label: 'updated' },
  failed: { cls: 'pill-errored', label: 'failed' },
  manual: { cls: 'pill-stopped', label: 'update it yourself' },
};

/** Follow one CLI upgrade job to its end, with the daemon's reason when it fails. */
async function upgradeCli(item: UpdateItem, clis: CliStatus[], token: string | undefined): Promise<void> {
  const cli = clis.find((c) => c.id === item.id);
  const manager = cli?.upgrade?.manager;
  if (!token) throw new Error('The daemon is not reachable yet.');
  if (!manager) throw new Error(cli?.upgrade?.reason ?? 'No in-app upgrade route is available.');
  let job = await api.startCliJob({ action: 'upgrade', cliId: item.id, manager }, token);
  while (job.status === 'running') {
    await new Promise((r) => setTimeout(r, 500));
    job = await api.cliJob(job.id);
  }
  if (job.status !== 'succeeded') {
    const tail = job.lines.filter((l) => l.trim()).slice(-1)[0];
    throw new Error(job.error ?? (tail ? tail.trim() : `${job.status}${job.exitCode !== undefined ? ` (exit ${job.exitCode})` : ''}`));
  }
}

/**
 * "n updates available" at the top of the manager, with one button that updates
 * every MCP server and CLI that has one. Each goes through the path its own row
 * already uses (a CLI's package-manager upgrade job, a server's pinned-version
 * bump), one after another, and each shows its own state. One failing never
 * stops the rest.
 */
export function UpdatesSection({ servers, token, toolUpdates, onFinished }: {
  servers: ServerStatus[] | null;
  token?: string;
  /** Changes whenever the update check reruns, so the CLI list is re-read. */
  toolUpdates: ToolUpdatesInfo | null;
  onFinished: () => void;
}) {
  const [clis, setClis] = useState<CliStatus[]>([]);
  const [run, setRun] = useState<UpdateItem[] | null>(null);
  const running = useRef(false);

  useEffect(() => {
    void api.clis().then(setClis).catch(() => {});
  }, [toolUpdates]);

  // Things that can run come first; the ones to do yourself sit under them.
  const candidates: UpdateItem[] = planUpdates([
    ...clis
      .filter((c) => c.found && c.updateAvailable && c.latestVersion)
      .map((c) => ({
        key: `cli:${c.id}`, kind: 'cli' as const, id: c.id, name: c.name, from: c.version, to: c.latestVersion,
        unavailableReason: c.upgrade?.command ? undefined : c.upgrade?.reason ?? 'No in-app upgrade route is available.',
      })),
    ...(servers ?? [])
      .filter((s) => s.updateAvailable && s.latestVersion)
      .map((s) => ({ key: `server:${s.id}`, kind: 'server' as const, id: s.id, name: s.name, to: s.latestVersion })),
  ]).sort((a, b) => Number(a.state === 'manual') - Number(b.state === 'manual'));

  const start = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setRun(candidates);
    try {
      await runUpdateAll(
        candidates,
        async (item) => {
          if (item.kind === 'cli') await upgradeCli(item, clis, token);
          else {
            const status = await api.updateServer(item.id);
            if (status.state === 'errored') throw new Error(status.error ?? 'the server did not start');
          }
        },
        setRun,
      );
    } finally {
      running.current = false;
      onFinished();
      void api.clis().then(setClis).catch(() => {});
    }
  }, [candidates, clis, token, onFinished]);

  const items = run ?? candidates;
  if (items.length === 0) return null;

  const progress = updateProgress(items);
  const busy = !!run && !progress.finished;
  const runnable = candidates.filter((i) => i.state === 'queued').length;
  const title = busy
    ? `Updating ${progress.settled + 1 > progress.total ? progress.total : progress.settled + 1} of ${progress.total}`
    : run
      ? progress.failed > 0
        ? `${progress.done} updated, ${progress.failed} failed`
        : progress.total > 0 ? `${progress.done} updated` : `${progress.manual} need a manual update`
      : `${items.length} update${items.length === 1 ? '' : 's'} available`;

  return (
    <section id="updates" className="dashboard-section upd-section" aria-label="Updates available">
      <div className="section-title">
        {title}
        <span className="rt">
          {run && progress.finished ? (
            <button className="btn sm btn-ghost" onClick={() => setRun(null)}>Dismiss</button>
          ) : (
            <button className="btn sm btn-accent" disabled={busy || runnable === 0} onClick={() => void start()}>
              {busy ? 'Updating…' : runnable === 0 ? 'Nothing to update here' : `Update all${runnable > 1 ? ` (${runnable})` : ''}`}
            </button>
          )}
        </span>
      </div>
      {run && progress.total > 0 && (
        <div
          className="upd-bar"
          role="progressbar"
          aria-label="Update progress"
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-valuenow={progress.settled}
        >
          <span style={{ width: `${(progress.settled / progress.total) * 100}%` }} className={progress.failed > 0 ? 'has-failed' : ''} />
        </div>
      )}
      <div className="panel"><div className="list">
        {items.map((i) => {
          const pill = STATE_PILL[i.state];
          return (
            <div className="list-row upd-row" key={i.key}>
              <div className="row between wrap-gap">
                <div className="row wrap-gap" style={{ gap: 8 }}>
                  <span className={`pill ${pill.cls}`}><span className="dot" />{pill.label}</span>
                  <span className="server-name">{i.name}</span>
                  <span className="chip">{i.kind === 'cli' ? 'CLI' : 'MCP server'}</span>
                  {i.to && <span className="small muted">{i.from ? `v${i.from} to v${i.to}` : `to v${i.to}`}</span>}
                </div>
              </div>
              {i.reason && (i.state === 'failed' || i.state === 'manual') && (
                <div className="small" style={{ marginTop: 3, color: i.state === 'failed' ? 'var(--danger)' : undefined }}>
                  {i.reason}
                </div>
              )}
            </div>
          );
        })}
      </div></div>
    </section>
  );
}
