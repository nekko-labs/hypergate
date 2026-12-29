import { useEffect, useState } from 'react';
import type { ServerPermissionsInfo, ServerStatus } from '@hypergate/shared';
import { api } from '../../api';
import { useToast } from '../../toast';
import { ToggleRow } from '../ToggleRow';

/**
 * What a browser sign-in is allowed to do, beyond the least it needs.
 *
 * Gmail connects read-only. Drafting and sending is its own switch: turning it
 * on asks Google again for exactly that (the sign-in keeps working meanwhile),
 * and the switch only reads "on" once Google has said yes, so it never claims
 * more than was granted. Renders nothing for a server with no such permissions.
 */
export interface AuthWindow {
  /** Reserve a window synchronously, inside the click (popup blockers). */
  reserve: () => Window | null;
  open: (url?: string, popup?: Window | null) => void;
}

export function SignInPermissions({ s, token, auth, onChange }: { s: ServerStatus; token?: string; auth: AuthWindow; onChange: () => void }) {
  const [info, setInfo] = useState<ServerPermissionsInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    const pull = () => void api.serverPermissions(s.id).then((v) => { if (live) setInfo(v); });
    pull();
    // A change finishes in the browser tab, so look again while the row is open.
    const t = setInterval(pull, 3000);
    return () => { live = false; clearInterval(t); };
  }, [s.id]);

  if (!info || info.permissions.length === 0) return null;

  const flip = async (id: string, enabled: boolean) => {
    if (!token) {
      toast.show("Couldn't reach the daemon's credentials. Reload the manager and try again.", 'error');
      return;
    }
    setBusy(id);
    const popup = auth.reserve();
    try {
      const next = await api.setServerPermission(s.id, id, enabled, token);
      auth.open(next.authUrl, popup);
      setInfo(next);
      toast.show(`Approve the change for ${s.name} in your browser`, 'success');
    } catch {
      auth.open(undefined, popup);
      toast.show(`Could not change ${s.name}'s permissions`, 'error');
    } finally {
      setBusy(null);
      onChange();
    }
  };

  return (
    <div>
      <p className="small muted" style={{ margin: '0 0 6px' }}>{info.provider} sign-in. {info.base}</p>
      {info.permissions.map((p) => (
        <ToggleRow
          key={p.id}
          label={p.label}
          desc={p.pending ? `${p.description} Waiting for you to approve it in your browser.` : p.description}
          checked={p.enabled}
          disabled={busy === p.id}
          onChange={(v) => void flip(p.id, v)}
        />
      ))}
    </div>
  );
}
