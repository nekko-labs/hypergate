import { useId } from 'react';

const paths = {
  back: 'M20 12H4m7-7-7 7 7 7',
  shield: 'M12 2q4 3 8.5 3v6q0 7-8.5 11Q3.5 18 3.5 11V5Q8 5 12 2Zm-3.7 9.6 2.6 2.6 5-5',
  read: 'M1.5 12q10.5-16 21 0-10.5 16-21 0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  change: 'M15 5l4 4M4 16 17 3q1-1 2 0l2 2q1 1 0 2L8 20l-5 1Z',
  delete: 'M3 6h18M9 6V3h6v3M5.5 6l1 14q0 1 1 1h9q1 0 1-1l1-14M10 10v7m4-7v7',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM12 14v3',
  ok: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0m-14 0 3 3.2 6-6.4',
  ask: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M9.4 9.2c0-3.5 5.7-3.5 5.7 0 0 2.7-3.1 2.5-3.1 4.4m0 3.5v.1',
  off: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M5.5 5.5l13 13',
  risk: 'M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3ZM12 9v4m0 3v.3',
  mcp: 'm2 11 7.6-7.6a3.4 3.4 0 0 1 4.8 4.8l-6.8 6.7m-2.8-1.2 7.7-7.6a3.4 3.4 0 1 1 4.8 4.8l-6.4 6.4q-1 1 0 2l2.5 2.5M13 11.6l4-4a3.2 3.2 0 0 1 4.5 4.5l-6.1 6.1',
  cli: 'm4 6 6 6-6 6m9 0h7',
  key: 'M14 13a6 6 0 1 0-3-3l-8 8v3h4v-3h3v-2zM17 7h.01',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
};
export function Icon({ name, size = 17 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" fill="none"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

/** A static gate, with deterministic paths so polling never changes the illustration. */
export function AccessGate() {
  const id = useId();
  return <svg className="access-gate" viewBox="-320 -110 640 220" aria-hidden="true" fill="none">
    <defs>
      <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="45" x2="330"><stop stopColor="var(--cyan)" /><stop offset="1" stopColor="var(--cyan)" stopOpacity=".08" /></linearGradient>
      <linearGradient id={id+'l'} gradientUnits="userSpaceOnUse" x1="-310" x2="-45"><stop stopColor="var(--violet)" stopOpacity="0" /><stop offset="1" stopColor="var(--accent)" /></linearGradient>
      <linearGradient id={id+'r'} x1=".22" x2=".82" y1="0" y2="1"><stop stopColor="var(--violet-deep)" />
        <stop offset=".3" stopColor="var(--accent)" /><stop offset=".95" stopColor="var(--cyan)" /></linearGradient>
    </defs>
    {['left', 'right'].map(side => <g className={'aa-gate-' + side} key={side}>{Array.from({length: 25}, (_, i) => {
      const y = i - 12, a = Math.sin(i * 1.8) * 9;
      return <path key={i} d={side === 'left' ? `M-310 ${-y*2.7}C-180 ${a-y*1.4} -165 ${y*4.3} -45 ${y*.96}` : `M45 ${y*.96}C145 ${-y*4.2} 191 ${a+y*1.7} 330 ${y*.68}`}
        stroke={`url(#${side === 'left' ? id + 'l' : id})`} opacity={i % 6 ? .22 : .74} />;
    })}</g>)}
    <g className="aa-gate-ring" stroke={`url(#${id}r)`}>
      <circle r="41" strokeWidth="13" opacity=".7" style={{filter: 'blur(6px)'}} /><circle r="41" strokeWidth="4" />
      {Array.from({length: 21}, (_, i) => <ellipse key={i} rx={46 + i%9} ry="39" opacity=".23" transform={`rotate(${i*19})`} />)}
      <circle r="39" stroke="white" opacity=".65" />
    </g>
  </svg>;
}
