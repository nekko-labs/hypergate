import { useCallback, useEffect, useRef, useState } from 'react';
import type { CliJob, GithubLoginStatus, LoginRequest, NpmLoginStatus } from '@hypergate/shared';
import { api, githubLoginApi, loginApi } from '../api';
import { useCopy } from '../lib/useCopy';
import { Dialog } from './Dialog';

/**
 * The prompt an agent's sign-in request opens: "Nekko Agent needs you to sign
 * in to npm". Filing the request brought this window to the front (raise.ts in
 * the daemon); this is what the person sees there. One step at a time: install
 * the CLI if it is missing, sign in on the vendor's site with their own passkey,
 * done. The session stays in the vault and goes to the agent that asked.
 */

/** The CLI each sign-in drives, and what installs it when it is missing. */
const CLI: Record<LoginRequest['service'], { cliId: string; installId: string; label: string; site: string; getUrl: string }> = {
  npm: { cliId: 'npm', installId: 'node', label: 'npm (it comes with Node.js)', site: 'npmjs.com', getUrl: 'https://nodejs.org' },
  github: { cliId: 'gh', installId: 'gh', label: 'GitHub CLI', site: 'github.com', getUrl: 'https://cli.github.com' },
};

const WHAT: Record<LoginRequest['service'], string> = {
  npm: 'The sign-in stays in Hypergate, not in ~/.npmrc. It is only handed to npm for publish, stage, trust, whoami, view, pack and dist-tag, with package scripts off, and it ends after two hours.',
  github: "The token stays in Hypergate's vault, never in gh's own config, and reaches commands only through hypergate run.",
};

type Status = NpmLoginStatus | GithubLoginStatus;
type Phase = 'confirming' | 'ask' | 'installing' | 'running' | 'done' | 'failed';

const hashRequestId = (): string | undefined => /^#login\/([^/]+)$/.exec(window.location.hash)?.[1];
const time = (iso?: string): string | undefined =>
  iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : undefined;

export function LoginPrompt({ token, onOpenChange }: { token?: string; onOpenChange?: (open: boolean) => void }) {
  const [requests, setRequests] = useState<LoginRequest[]>([]);
  const [current, setCurrent] = useState<LoginRequest | null>(null);
  const [phase, setPhase] = useState<Phase>('ask');
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<boolean | undefined>(undefined);
  const [job, setJob] = useState<CliJob | null>(null);
  const [copied, copy] = useCopy();
  const opened = useRef<string | undefined>(undefined);

  const isOpen = current !== null;
  useEffect(() => { onOpenChange?.(isOpen); }, [isOpen, onOpenChange]);

  const starting = useRef(false);
  const revision = useRef(0);
  const refresh = useCallback(() => {
    const version = revision.current;
    void loginApi.requests().then((r) => {
      if (version === revision.current) setRequests(r.requests);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 3000);
    window.addEventListener('hashchange', refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener('hashchange', refresh);
    };
  }, [refresh]);

  // Pick the request to show: the one a link named, else the one waiting longest.
  // A prompt already on screen stays until it is finished or put away.
  useEffect(() => {
    if (current || !token) return;
    const wanted = hashRequestId();
    const next = requests.find((r) => r.id === wanted) ?? requests[0];
    if (!next) return;
    setCurrent(next);
    setPhase('ask');
    setStatus(null);
    setError(null);
    setJob(null);
    setInstalled(undefined);
  }, [requests, current, token]);

  // Is the CLI there? Checked when a prompt opens and after an install.
  const checkCli = useCallback(async (req: LoginRequest) => {
    const clis = await api.clis().catch(() => []);
    setInstalled(clis.some((c) => c.id === CLI[req.service].cliId && c.found));
  }, []);
  useEffect(() => {
    if (current) void checkCli(current);
  }, [current, checkCli]);

  // Follow a sign-in in progress until it lands.
  useEffect(() => {
    if (phase !== 'running' || !token || !current) return;
    const poll = async () => {
      try {
        const s = current.service === 'npm' ? await loginApi.npmStatus(token) : await githubLoginApi.status(token);
        setStatus(s);
        if (s.state === 'done') setPhase('done');
        else if (s.state === 'failed' || s.state === 'cancelled') {
          setPhase('failed');
          setError(s.state === 'cancelled' ? 'The sign-in was cancelled.' : s.error ?? 'The sign-in did not finish.');
        }
      } catch {
        /* the next poll will tell */
      }
    };
    void poll();
    const t = setInterval(() => void poll(), 1500);
    return () => clearInterval(t);
  }, [phase, token, current]);

  // Open the vendor's sign-in page once its link exists: the person just asked
  // for this, and the link is the only thing left for them to do.
  useEffect(() => {
    const url = status?.verificationUrl;
    if (phase === 'running' && url && opened.current !== url) {
      opened.current = url;
      window.open(url, '_blank', 'noopener');
    }
  }, [phase, status?.verificationUrl]);

  // Follow an install.
  useEffect(() => {
    if (phase !== 'installing' || !job || !current) return;
    if (job.status !== 'running') {
      void checkCli(current).then(() => setPhase('ask'));
      if (job.status !== 'succeeded') setError(job.error ?? `The install did not finish (exit ${job.exitCode ?? '?'}).`);
      return;
    }
    const t = setTimeout(() => void api.cliJob(job.id).then(setJob).catch(() => {}), 1200);
    return () => clearTimeout(t);
  }, [phase, job, current, checkCli]);

  if (!current) return null;
  const cli = CLI[current.service];

  const close = () => {
    revision.current++;
    setRequests((rows) => rows.filter((r) => r.id !== current.id));
    setCurrent(null);
    if (hashRequestId() === current.id) history.replaceState(null, '', window.location.pathname + window.location.search);
    refresh();
  };
  const notNow = async () => {
    if (!token || starting.current) return;
    try {
      await loginApi.dismiss(current.id, token);
    } catch (e) {
      if (!(e instanceof Error && e.message === 'not_found')) {
        setError('Could not dismiss the request. Try again.');
        return;
      }
    }
    close();
  };
  const signIn = async () => {
    if (!token || starting.current) return;
    starting.current = true;
    setPhase('confirming');
    setError(null);
    try {
      setStatus(await loginApi.start(current.id, token));
      setPhase('running');
    } catch (e) {
      setPhase('failed');
      setError(e instanceof Error ? e.message : 'Could not start the sign-in');
    } finally {
      starting.current = false;
    }
  };
  const cancel = async () => {
    if (!token) return;
    await (current.service === 'npm' ? loginApi.npmCancel(token) : githubLoginApi.cancel(token)).catch(() => {});
  };
  const install = async () => {
    if (!token) return;
    setError(null);
    try {
      setJob(await api.startCliJob({ action: 'install', cliId: cli.installId }, token));
      setPhase('installing');
    } catch (e) {
      setError(`Hypergate could not install it here (${e instanceof Error ? e.message : 'unknown error'}). Get it from ${cli.getUrl}, then check again.`);
    }
  };

  const npm = status as NpmLoginStatus | null;
  const gh = status as GithubLoginStatus | null;
  // Other agents waiting on the same sign-in: one sign-in answers them all.
  const more = requests.filter((r) => r.id !== current.id && r.service === current.service && r.profile === current.profile).length;

  return (
    <Dialog
      width={620}
      onClose={phase === 'running' ? () => {} : phase === 'done' ? close : () => void notNow()}
      title={
        phase === 'done'
          ? <>Signed in to {current.serviceName}</>
          : <>{current.agentName} needs you to sign in to {current.serviceName}</>
      }
      description={phase === 'done' ? undefined : current.reason ? <>“{current.reason}”</> : undefined}
    >
      <div className="login-prompt" data-login-prompt={current.service} data-phase={phase}>
        {phase === 'confirming' ? (
          <p role="status" className="login-lead">
            {/Windows/i.test(navigator.userAgent) ? (
              <><strong>Waiting for Windows Security…</strong><br />If the prompt is hidden, press Alt+Tab and select Windows Security. Confirm or cancel there.</>
            ) : 'Waiting for confirmation… Check for a security prompt on your computer.'}
          </p>
        ) : phase === 'done' ? (
          <>
            <p className="login-lead">
              {npm?.login || gh?.login ? <>Signed in as <b>{npm?.login ?? gh?.login}</b>. </> : null}
              {current.agentName} can use it now
              {current.service === 'npm' && npm?.expiresAt ? <> until {time(npm.expiresAt)}</> : null}. Go back to {current.agentName}; it can carry on.
            </p>
            <div className="login-actions">
              <button className="btn btn-primary login-big" onClick={close}>Done</button>
            </div>
          </>
        ) : installed === false && phase !== 'running' ? (
          <>
            <p className="login-lead">{cli.label} is not installed on this computer, so there is nothing to sign in with yet.</p>
            {phase === 'installing' && job && (
              <pre className="login-log mono small">{job.lines.slice(-6).join('\n') || `Running ${job.command}…`}</pre>
            )}
            <div className="login-actions">
              <button className="btn btn-ghost" onClick={() => void notNow()} disabled={phase === 'installing'}>Not now</button>
              <a className="btn" href={cli.getUrl} target="_blank" rel="noreferrer">Get it yourself</a>
              <button className="btn btn-primary login-big" onClick={() => void install()} disabled={!token || phase === 'installing'}>
                {phase === 'installing' ? 'Installing…' : `Install ${current.service === 'npm' ? 'Node.js' : 'GitHub CLI'}`}
              </button>
            </div>
          </>
        ) : phase === 'running' ? (
          <>
            {status?.state === 'storing' ? (
              <p className="login-lead">Signed in. Moving the session into the vault…</p>
            ) : status?.verificationUrl ? (
              <>
                <p className="login-lead">Finish on {cli.site} with your passkey or 2FA. This window updates when you are done.</p>
                {current.service === 'github' && gh?.code && (
                  <div className="login-code">
                    <span className="small muted">Enter this code on GitHub</span>
                    <span className="mono login-digits">{gh.code}</span>
                    <button className="btn sm" onClick={() => copy('login-code', gh.code!, 'Code copied')}>{copied === 'login-code' ? 'Copied!' : 'Copy'}</button>
                  </div>
                )}
                <div className="login-actions">
                  <button className="btn btn-ghost" onClick={() => void cancel()}>Cancel</button>
                  <a className="btn btn-primary login-big" href={status.verificationUrl} target="_blank" rel="noreferrer">Open {cli.site}</a>
                </div>
              </>
            ) : (
              <p className="login-lead">Starting the sign-in…</p>
            )}
          </>
        ) : (
          <>
            <p className="login-lead">
              Sign in on {cli.site} with your own account. {WHAT[current.service]}
            </p>
            <p className="small muted">
              Only {current.agentName} gets it{more ? `, and the ${more} other agent${more === 1 ? '' : 's'} waiting on ${current.serviceName}` : ''}. Your computer may ask you to confirm that first.
            </p>
            <div className="login-actions">
              <button className="btn btn-ghost" onClick={() => void notNow()}>Not now</button>
              <button className="btn btn-primary login-big" onClick={() => void signIn()} disabled={!token || installed === undefined}>
                Sign in to {current.serviceName}
              </button>
            </div>
          </>
        )}
        {error && phase !== 'done' && <p className="small login-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
