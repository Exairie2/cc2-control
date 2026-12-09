import { TempPoint } from '../lib/printer';

/** Tiny dependency-free SVG line chart for nozzle / bed temperature. */
export function TempChart({ data, height = 120 }: { data: TempPoint[]; height?: number }) {
  const W = 600;
  const H = height;
  if (data.length < 2) return <div className="flex items-center justify-center text-xs text-mute" style={{ height }}>Collecting data…</div>;
  const t0 = data[0].t;
  const t1 = data[data.length - 1].t;
  const maxV = Math.max(60, ...data.map((d) => Math.max(d.nozzle, d.bed))) * 1.1;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - (v / maxV) * (H - 8) - 2;
  const path = (k: 'nozzle' | 'bed') => data.map((d, i) => `${i ? 'L' : 'M'}${x(d.t).toFixed(1)},${y(d[k]).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} role="img" aria-label="Temperature history">
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} stroke="rgb(var(--c-line))" strokeDasharray="3 5" />)}
      <path d={path('bed')} fill="none" stroke="#29b6f6" strokeWidth="2" strokeLinejoin="round" />
      <path d={path('nozzle')} fill="none" stroke="#ef5350" strokeWidth="2" strokeLinejoin="round" />
      <text x="6" y="12" fontSize="11" fill="rgb(var(--c-mute))">{Math.round(maxV)}°C</text>
    </svg>
  );
}
