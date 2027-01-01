import { useId } from 'react';

/** Deterministic, so a poll never redraws the picture differently. */
const noise = (() => { let s = 79; return () => (s = s * 16807 % 2147483647) / 2147483647; })();
const DUST = Array.from({ length: 110 }, () => ({
  x: Math.round((noise() - .5) * 960), y: Math.round((noise() - .5) * 330), r: +(noise() ** 3 * 1.5 + .3).toFixed(1),
  violet: noise() < .5, o: +(.12 + noise() * .5).toFixed(2),
}));
const HAIR = Array.from({ length: 31 }, (_, i) => ({ rx: 79 + noise() * 19, ry: 73 + noise() * 8, o: .08 + noise() * .43, turn: i * 19 }));
const strand = (k: 1 | -1, i: number): string => {
  const y = i - 13, a = Math.sin(i * 1.8) * 12;
  return `M${k * 78} ${(y * 2.3).toFixed(1)}C${k * 190} ${(-y * 7.5).toFixed(1)} ${k * 255} ${(a + y * 3).toFixed(1)} ${k * 420} ${(y * .5).toFixed(1)}`;
};
const STILL = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The gate between agents (left) and an app (right). Each half lights on its own. */
export function StageGate() {
  const id = useId().replace(/:/g, '');
  const side = (k: 1 | -1) => {
    const name = k < 0 ? 'left' : 'right';
    return (
      <g className={`cs-side cs-${name}`}>
        <g stroke={`url(#${id}${name})`}>
          {Array.from({ length: 27 }, (_, i) => <path key={i} d={strand(k, i)} opacity={i % 6 ? .24 : .8} strokeWidth={i % 6 ? .8 : 1.3} />)}
        </g>
        {!STILL && [6, 12, 18, 24].map((i, n) => (
          <g className="cs-light" key={i}>
            <circle r="8" filter={`url(#${id}blur)`} /><circle r="2.5" />
            <animateMotion dur="2.6s" begin={`${-n * .65}s`} repeatCount="indefinite" path={strand(k, i)}
              keyPoints={k < 0 ? '1;0' : '0;1'} keyTimes="0;1" calcMode="linear" />
          </g>
        ))}
      </g>
    );
  };
  return (
    <svg className="cs-gate" viewBox="-480 -170 960 340" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id + 'left'} gradientUnits="userSpaceOnUse" x1="-420" x2="-70">
          <stop stopColor="var(--violet)" stopOpacity=".15" /><stop offset=".5" stopColor="var(--accent)" /><stop offset="1" stopColor="var(--accent)" />
        </linearGradient>
        <linearGradient id={id + 'right'} gradientUnits="userSpaceOnUse" x1="70" x2="420">
          <stop stopColor="var(--info)" /><stop offset=".5" stopColor="var(--cyan)" /><stop offset="1" stopColor="var(--cyan)" stopOpacity=".2" />
        </linearGradient>
        <linearGradient id={id + 'ring'} x1=".22" x2=".82" y1="0" y2="1">
          <stop stopColor="var(--violet-deep)" /><stop offset=".3" stopColor="var(--accent)" /><stop offset=".6" stopColor="var(--info)" /><stop offset=".95" stopColor="var(--cyan)" />
        </linearGradient>
        <radialGradient id={id + 'mist'}>
          <stop stopColor="var(--violet-deep)" stopOpacity=".14" /><stop offset=".4" stopColor="var(--violet-deep)" stopOpacity=".25" /><stop offset="1" stopColor="var(--violet-deep)" stopOpacity="0" />
        </radialGradient>
        <filter id={id + 'blur'} x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="6" /></filter>
      </defs>
      <ellipse className="cs-mist" rx="330" ry="168" fill={`url(#${id}mist)`} />
      {DUST.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={d.r} opacity={d.o} fill={d.violet ? 'var(--accent)' : 'var(--cyan)'} />)}
      {side(-1)}{side(1)}
      <circle className="cs-wave" r="78" stroke={`url(#${id}ring)`} strokeWidth="2" />
      <circle className="cs-wave cs-wave-2" r="78" stroke={`url(#${id}ring)`} strokeWidth="2" />
      <g className="cs-ring" stroke={`url(#${id}ring)`}>
        <circle r="75" strokeWidth="20" opacity=".65" filter={`url(#${id}blur)`} /><circle r="75" strokeWidth="6" />
        <g className="cs-hair">{HAIR.map((h, i) => <ellipse key={i} rx={h.rx} ry={h.ry} opacity={h.o} transform={`rotate(${h.turn})`} />)}</g>
        <circle r="72" stroke="white" opacity=".7" />
      </g>
    </svg>
  );
}
