import { APP_MARKS } from '../../lib/app-marks';

/** An app's own logo, or its first letter when we have none we may ship. */
export function AppMark({ id, name, size = 32, warn = false, off = false }: { id: string; name: string; size?: number; warn?: boolean; off?: boolean }) {
  const mark = APP_MARKS[id.replace(/^(server|key):/, '')];
  return (
    <span className={`app-mark ${off ? 'is-off' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      {mark
        ? <svg viewBox="0 0 24 24" width={size * 0.54} height={size * 0.54} style={{ color: mark.color }}><path fill="currentColor" fillRule="evenodd" d={mark.path} /></svg>
        : <b style={{ fontSize: Math.round(size * 0.42) }}>{(name.trim()[0] ?? '?').toUpperCase()}</b>}
      {warn && <span className="app-mark-dot" />}
    </span>
  );
}
