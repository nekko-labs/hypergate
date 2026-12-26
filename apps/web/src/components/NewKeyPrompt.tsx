import { useEffect, useRef, useState } from 'react';
import type { CredentialGuideInfo, NewKeyRequest } from '@hypergate/shared';
import { api, newKeyApi } from '../api';
import { useToast } from '../toast';
import { Dialog } from './Dialog';
import { GuideHint } from './GuideHint';

/**
 * The form an agent's request for a missing key opens: "Claude Code needs your
 * Fly.io API token". The person pastes the value here, so it never passes
 * through the agent or its chat.
 *
 * Closing it is not an answer: the person may be off creating the key, so the
 * request keeps waiting in the list. Only Dismiss tells the agent no.
 *
 * Everything the agent wrote is shown as its words and rendered as text. The
 * only link comes from Hypergate's own guide.
 */

const hashId = (): string | undefined => /^#new-key\/([^/]+)$/.exec(window.location.hash)?.[1];
const clearHash = () => history.replaceState(null, '', window.location.pathname + window.location.search);

export function NewKeyPrompt({ token, requests, hold, openId, onOpen, onClosed, onChange }: {
  token?: string;
  requests: NewKeyRequest[];
  /** Another prompt is on screen; wait for it. */
  hold: boolean;
  /** The request picked from the list. */
  openId?: string;
  onOpen: () => void;
  onClosed: () => void;
  /** A request was answered: re-read the lists. */
  onChange: () => void;
}) {
  const [current, setCurrent] = useState<NewKeyRequest | null>(null);
  /** When each request was closed here, so it reopens only if Hypergate is brought forward for it again. */
  const closedAt = useRef(new Map<string, string>());

  useEffect(() => {
    if (current || !token || hold) return;
    const wanted = openId ?? hashId();
    const next =
      requests.find((r) => r.id === wanted) ??
      requests.find((r) => r.shownAt && r.shownAt !== closedAt.current.get(r.id));
    if (!next) return;
    if (hashId() === next.id) clearHash();
    setCurrent(next);
    onOpen();
  }, [requests, current, token, hold, openId, onOpen]);

  if (!current || !token) return null;
  const close = () => {
    const latest = requests.find((r) => r.id === current.id) ?? current;
    if (latest.shownAt) closedAt.current.set(current.id, latest.shownAt);
    setCurrent(null);
    onClosed();
  };
  return <NewKeyForm key={current.id} r={current} token={token} onClose={close} onAnswered={() => { close(); onChange(); }} />;
}

function NewKeyForm({ r, token, onClose, onAnswered }: {
  r: NewKeyRequest;
  token: string;
  onClose: () => void;
  onAnswered: () => void;
}) {
  const [guide, setGuide] = useState<CredentialGuideInfo | undefined>();
  const [lockdown, setLockdown] = useState<boolean | undefined>();
  const [value, setValue] = useState('');
  const [name, setName] = useState(r.name);
  const [programs, setPrograms] = useState('');
  const [busy, setBusy] = useState<'allow' | 'store' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const custom = !r.service;
  const keyField = useRef<HTMLInputElement>(null);
  // After the dialog has put focus on its close button, where a stray Enter would close it.
  useEffect(() => {
    const f = requestAnimationFrame(() => keyField.current?.focus());
    return () => cancelAnimationFrame(f);
  }, []);

  useEffect(() => {
    if (r.service) void api.credentialGuides().then((gs) => setGuide(gs.find((g) => g.service === r.service))).catch(() => {});
    void api.lockdown().then((l) => setLockdown(l.enabled)).catch(() => {});
  }, [r.service]);

  // Under lockdown a key reaches only the programs it is bound to, so ask when nothing binds it.
  const asksProgram = lockdown === true && (custom || (guide !== undefined && !guide.clis?.length));

  const save = async (allow: boolean) => {
    if (busy || !value.trim()) return;
    setBusy(allow ? 'allow' : 'store');
    setError(null);
    const res = await newKeyApi.save(r.id, {
      value,
      allow,
      ...(custom ? { name } : {}),
      ...(asksProgram ? { programs: programs.split(/[\s,]+/).filter(Boolean) } : {}),
    }, token);
    setBusy(null);
    if (!res.ok) {
      setError(res.consent === 'denied' ? `${res.error} The key is still here, so you can try again.` : res.error);
      return;
    }
    setValue('');
    toast.show(
      res.granted
        ? `Saved. ${r.agentName} can use it now${res.consent === 'unavailable' ? ' (this computer cannot ask for confirmation)' : ''}`
        : `Saved. ${r.agentName} cannot use it until you allow it`,
      'success',
    );
    onAnswered();
  };
  const dismiss = async () => {
    if (busy) return;
    setBusy('dismiss');
    if (await newKeyApi.dismiss(r.id, token)) return onAnswered();
    setBusy(null);
    setError('Could not dismiss the request. Try again.');
  };

  const waiting = busy === 'allow' || busy === 'store';
  const canSave = !!value.trim() && (!custom || !!name.trim()) && !busy;
  return (
    <Dialog
      width={620}
      onClose={waiting ? () => {} : onClose}
      title={custom ? <>{r.agentName} needs a key for {r.envVar}</> : <>{r.agentName} needs your {r.name}</>}
      description={r.reason ? <>{r.agentName} says: “{r.reason}”</> : undefined}
    >
      <form
        className="login-prompt"
        data-new-key={r.service ?? 'custom'}
        autoComplete="off"
        onSubmit={(e) => { e.preventDefault(); void save(true); }}
      >
        <p className="login-lead">
          {custom
            ? 'Paste the key here. It goes into your vault, not the chat. Hypergate has no guide for this one, so check with its provider where to create it.'
            : 'Create it with the provider, then paste it here. It goes into your vault, not the chat.'}
        </p>
        <div className="row wrap-gap" style={{ gap: 8 }}>
          {guide && <GuideHint g={guide} />}
          <span className="chip mono">{r.envVar}</span>
          {r.profile && <span className="chip" title="The account the agent asked for">{r.profile}</span>}
          {!!guide?.clis?.length && <span className="small muted">for {guide.clis.join(', ')}</span>}
        </div>
        {custom && (
          <label className="nk-field">
            <span className="small">Name{r.name !== r.envVar && <span className="muted"> (suggested by {r.agentName})</span>}</span>
            <input value={name} maxLength={60} disabled={waiting} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="nk-field">
          <span className="small">{custom ? 'Key' : r.name}</span>
          <input
            ref={keyField}
            type="password"
            className="mono"
            placeholder="Paste the key"
            value={value}
            disabled={waiting}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => { setValue(e.target.value); setError(null); }}
            onPaste={(e) => {
              // A one-line field would drop the line breaks and store a broken key.
              if (!/[\r\n]/.test(e.clipboardData.getData('text').trim())) return;
              e.preventDefault();
              setError('That has several lines, like a key file. Hypergate can only hold one-line keys for now.');
            }}
          />
        </label>
        {asksProgram && (
          <label className="nk-field">
            <span className="small">Program that may use it</span>
            <input className="mono" placeholder="acme" value={programs} disabled={waiting} spellCheck={false} onChange={(e) => setPrograms(e.target.value)} />
          </label>
        )}
        {error && <p className="small login-error" role="alert">{error}</p>}
        {lockdown !== undefined && (
          <p className="small muted nk-note">
            {!lockdown
              ? `Credential lockdown is off, so ${r.agentName} can read the value once you allow it.`
              : asksProgram
                ? 'Lockdown is on, so no command gets this key until you name one.'
                : <>Commands get it through <span className="mono">hypergate run</span>. {r.agentName} never sees the value.</>}
          </p>
        )}
        <div className="login-actions">
          <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => void dismiss()}>Dismiss</button>
          <button type="button" className="btn" disabled={!canSave} onClick={() => void save(false)}>
            {busy === 'store' ? 'Saving…' : 'Save only'}
          </button>
          <button type="submit" className="btn btn-primary" disabled={!canSave}>
            {busy === 'allow' ? 'Waiting for confirmation…' : 'Save and allow'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
