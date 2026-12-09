import { useEffect, useState } from 'react';
import { Activity, Camera, Fan, Gauge, Layers, Move, Pause, Play, Printer as PrinterIcon, Square, Thermometer, Lightbulb } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { can, useAuth } from '../../lib/auth';
import { fmtDate, fmtDuration, fmtTemp } from '../../lib/format';
import { useCaps, usePrinter } from '../../lib/printer';
import { useAction } from '../../lib/useAction';
import { Confirm, Empty, Panel, ProgressBar } from '../../components/ui';
import { TempChart } from '../../components/TempChart';

export const thumbSrc = (t?: string | null) => (!t ? '' : t.startsWith('data:') ? t : `data:image/png;base64,${t}`);

function useCan(min: 'operator' | 'admin' = 'operator') {
  const user = useAuth((s) => s.user);
  return can(user, min);
}

export function StatusPanel() {
  const s = usePrinter((x) => x.state);
  const canOp = useCan();
  const { busy, run } = useAction();
  const [stop, setStop] = useState(false);
  const printing = s?.printState === 'printing';
  const paused = s?.printState === 'paused';
  const active = printing || paused;
  const progress = s?.machine?.progress ?? 0;

  return (
    <Panel title="Status" icon={<PrinterIcon size={18} />}>
      {!s?.connected ? (
        <Empty>The printer is offline or not configured yet. Check Settings → Printers.</Empty>
      ) : (
        <div className="space-y-4">
          <div className="flex gap-4">
            <div className="grid h-24 w-24 shrink-0 place-items-center overflow-hidden rounded-md bg-raised">
              {s.thumbnail ? <img src={thumbSrc(s.thumbnail)} alt="Print preview" className="h-full w-full object-contain" /> : <Layers className="text-mute" size={32} />}
            </div>
            <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-mute">File</dt><dd className="truncate font-medium" title={s.print?.filename}>{active ? s.print?.filename || '–' : '–'}</dd>
              <dt className="text-mute">Layer</dt><dd>{active && s.print?.current_layer != null ? s.print.current_layer : '–'}</dd>
              <dt className="text-mute">Elapsed</dt><dd>{active ? fmtDuration(s.print?.print_duration) : '–'}</dd>
              <dt className="text-mute">Remaining</dt><dd>{active ? fmtDuration(s.print?.remaining_time_sec) : '–'}</dd>
            </dl>
          </div>
          {active && <ProgressBar value={progress} />}
          {canOp && active && (
            <div className="flex flex-wrap gap-2">
              {printing && <button className="btn" disabled={busy} onClick={() => run(() => api.post('/printer/print/pause'), 'Pausing')}><Pause size={16} />Pause</button>}
              {paused && <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.post('/printer/print/resume'), 'Resuming')}><Play size={16} />Resume</button>}
              <button className="btn btn-danger" disabled={busy} onClick={() => setStop(true)}><Square size={14} />Stop</button>
            </div>
          )}
          {(s.machine?.exception_status?.length ?? 0) > 0 && (
            <div className="rounded-md border border-bad/50 bg-bad/10 p-2 text-sm text-bad">
              {s.machine!.exception_status!.map((e: any, i: number) => <div key={i}>{typeof e === 'object' ? e.description || `Error code ${e.code}` : `Error code ${e}`}</div>)}
            </div>
          )}
        </div>
      )}
      {stop && <Confirm danger title="Stop the print?" message="This cancels the job and it cannot be resumed." confirmLabel="Stop print" onCancel={() => setStop(false)}
        onConfirm={async () => { setStop(false); await run(() => api.post('/printer/print/stop'), 'Stop command accepted'); }} />}
    </Panel>
  );
}

export function WebcamPanel() {
  return <Panel title="Webcam" icon={<Camera size={18} />}><CameraView /></Panel>;
}

export function CameraView({ large = false }: { large?: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  const pid = usePrinter((x) => x.selectedId);
  useEffect(() => {
    setFailed(false); setToken(null);
    let live = true;
    api.post<{ token: string }>('/auth/camera-token').then((r) => live && setToken(r.data.token)).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [nonce, pid]);
  return (
    <div className={`relative overflow-hidden rounded-md bg-black ${large ? '' : 'aspect-video'}`}>
      {token && !failed && <img src={`/api/v1/camera/stream?token=${token}&printer=${pid ?? ''}`} alt="Printer camera" className="h-full w-full object-contain" onError={() => setFailed(true)} />}
      {(failed || !token) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-mute">
          {failed ? 'Camera unavailable' : 'Loading…'}
          {failed && <button className="btn" onClick={() => { setFailed(false); setToken(null); setNonce(nonce + 1); }}>Retry</button>}
        </div>
      )}
    </div>
  );
}

const STEPS = [0.1, 1, 10, 50];
export function ControlPanel() {
  const s = usePrinter((x) => x.state);
  const canOp = useCan();
  const { busy, run } = useAction();
  const [step, setStep] = useState(10);
  const disabled = !canOp || !s?.connected || s.printState !== 'idle' || busy;
  const jog = (axis: 'x' | 'y' | 'z', sign: 1 | -1) => run(() => api.post('/printer/jog', { axis, distance: sign * step }));
  const home = (axes: string) => run(() => api.post('/printer/home', { axes }), 'Homing');
  const pos = s?.position;
  const Btn = ({ label, onClick, cls = '' }: { label: string; onClick: () => void; cls?: string }) => (
    <button className={`btn h-10 ${cls}`} disabled={disabled} onClick={onClick}>{label}</button>
  );
  return (
    <Panel title="Toolhead" icon={<Move size={18} />}>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Btn label="Home all" onClick={() => home('xyz')} />
          <Btn label="Home XY" onClick={() => home('xy')} />
          <Btn label="Home Z" onClick={() => home('z')} />
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <div className="grid grid-cols-3 gap-1.5" aria-label="XY jog pad">
            <span /><Btn label="Y+" onClick={() => jog('y', 1)} /><span />
            <Btn label="X−" onClick={() => jog('x', -1)} /><Btn label="⌂" onClick={() => home('xy')} /><Btn label="X+" onClick={() => jog('x', 1)} />
            <span /><Btn label="Y−" onClick={() => jog('y', -1)} /><span />
          </div>
          <div className="grid gap-1.5" aria-label="Z jog">
            <Btn label="Z+" onClick={() => jog('z', 1)} /><Btn label="Z−" onClick={() => jog('z', -1)} />
          </div>
          <div>
            <span className="label">Step (mm)</span>
            <div className="flex gap-1">
              {STEPS.map((v) => <button key={v} onClick={() => setStep(v)} className={`btn px-2.5 ${step === v ? 'btn-primary' : ''}`}>{v}</button>)}
            </div>
            <p className="mt-3 font-mono text-xs text-mute">X {pos?.x?.toFixed(1) ?? '–'} · Y {pos?.y?.toFixed(1) ?? '–'} · Z {pos?.z?.toFixed(2) ?? '–'}</p>
            <p className="font-mono text-xs text-mute">Homed: {s?.toolhead?.homed_axes || 'none'}</p>
          </div>
        </div>
        {s?.connected && s.printState !== 'idle' && <p className="text-xs text-mute">Movement is disabled while a print is active.</p>}
      </div>
    </Panel>
  );
}

const PRESETS = [
  { label: 'PLA', nozzle: 200, bed: 60 }, { label: 'PETG', nozzle: 235, bed: 80 },
  { label: 'ABS', nozzle: 250, bed: 100 }, { label: 'Off', nozzle: 0, bed: 0 },
];

function TempRow({ name, color, cur, target, max, disabled, onSet }: { name: string; color: string; cur?: number; target?: number; max: number; disabled: boolean; onSet?: (v: number) => void }) {
  const [v, setV] = useState('');
  const submit = () => {
    const n = Number(v);
    if (v === '' || !Number.isFinite(n) || n < 0 || n > max) return;
    onSet?.(Math.round(n));
    setV('');
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="h-3 w-3 rounded-full" style={{ background: color }} />
      <span className="w-16 font-medium">{name}</span>
      <span className="w-20 font-mono">{fmtTemp(cur)}</span>
      <span className="w-16 font-mono text-mute">→ {target ? `${target}°C` : 'off'}</span>
      {onSet && (
        <form className="ml-auto flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input className="input !w-20 !py-1 font-mono" type="number" min={0} max={max} step={1} inputMode="numeric" placeholder="°C" value={v}
            onChange={(e) => setV(e.target.value)} disabled={disabled} aria-label={`${name} target temperature`} />
          <button className="btn !py-1" disabled={disabled || v === ''}>Set</button>
          <button type="button" className="btn btn-ghost !py-1" disabled={disabled} onClick={() => onSet(0)} title={`Turn ${name.toLowerCase()} heater off`}>Off</button>
        </form>
      )}
    </div>
  );
}

export function TemperaturePanel() {
  const s = usePrinter((x) => x.state);
  const temps = usePrinter((x) => x.temps);
  const caps = useCaps();
  const canOp = useCan();
  const { busy, run } = useAction();
  const printing = s?.printState !== 'idle';
  const disabled = !canOp || !s?.connected || busy || (printing && caps.temperatureWhilePrinting === false);
  const set = (body: { nozzle?: number; bed?: number }, msg: string) => run(() => api.post('/printer/temperature', body), msg);
  return (
    <Panel title="Temperatures" icon={<Thermometer size={18} />}>
      <div className="space-y-3">
        <TempRow name="Nozzle" color="#ef5350" cur={s?.extruder?.temperature} target={s?.extruder?.target} max={300} disabled={disabled} onSet={canOp ? (n) => set({ nozzle: n }, n ? `Nozzle target ${n}°C` : 'Nozzle off') : undefined} />
        <TempRow name="Bed" color="#29b6f6" cur={s?.bed?.temperature} target={s?.bed?.target} max={120} disabled={disabled} onSet={canOp ? (n) => set({ bed: n }, n ? `Bed target ${n}°C` : 'Bed off') : undefined} />
        {s?.chamber?.temperature != null && <TempRow name="Chamber" color="#ab47bc" cur={s.chamber.temperature} max={0} disabled />}
        {canOp && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="label mb-0 mr-1">Presets</span>
            {PRESETS.map((p) => (
              <button key={p.label} className="btn !py-1 text-xs" disabled={disabled}
                title={p.nozzle ? `Nozzle ${p.nozzle}°C, bed ${p.bed}°C` : 'Turn both heaters off'}
                onClick={() => set({ nozzle: p.nozzle, bed: p.bed }, p.nozzle ? `${p.label}: ${p.nozzle}°C / ${p.bed}°C` : 'Heaters off')}>{p.label}</button>
            ))}
          </div>
        )}
        <TempChart data={temps} />
      </div>
    </Panel>
  );
}

const SPEED_MODES = ['Silent', 'Balanced', 'Sport', 'Ludicrous']; // labels are an assumption; verify on hardware
export function ControlsPanel() {
  const s = usePrinter((x) => x.state);
  const canOp = useCan();
  const { busy, run } = useAction();
  const fan = (name: string) => s?.fans?.[name]?.speed ?? 0;
  const [local, setLocal] = useState<Record<string, number>>({});
  const caps = useCaps();
  const fans: [string, string][] = ([['fan', 'Part fan'], ['aux_fan', 'Aux fan'], ['box_fan', 'Chamber fan']] as [string, string][]).filter(([k]) => !caps.fans || caps.fans.includes(k));
  const disabled = !canOp || !s?.connected || busy;
  return (
    <Panel title={caps.led === false ? "Fans" : "Fans, light & speed"} icon={<Fan size={18} />}>
      <div className="space-y-4">
        {fans.filter(([k]) => s?.fans?.[k] !== undefined || k === 'fan').map(([k, label]) => (
          <div key={k}>
            <div className="mb-1 flex justify-between text-xs"><span className="label mb-0">{label}</span><span className="font-mono">{Math.round(local[k] ?? fan(k))}</span></div>
            <input type="range" min={0} max={100} step={5} className="w-full accent-[rgb(var(--c-accent))]" disabled={disabled}
              value={local[k] ?? fan(k)} onChange={(e) => setLocal({ ...local, [k]: Number(e.target.value) })}
              onMouseUp={() => run(() => api.post('/printer/fan', { name: k, speed: Math.round(local[k] ?? fan(k)) }))}
              onTouchEnd={() => run(() => api.post('/printer/fan', { name: k, speed: Math.round(local[k] ?? fan(k)) }))}
              onKeyUp={() => run(() => api.post('/printer/fan', { name: k, speed: Math.round(local[k] ?? fan(k)) }))} />
          </div>
        ))}
        {caps.led !== false && <div className="flex items-center gap-2">
          <Lightbulb size={16} className="text-mute" />
          <button className={`btn ${s?.led?.status ? 'btn-primary' : ''}`} disabled={disabled} onClick={() => run(() => api.post('/printer/led', { on: !s?.led?.status }))}>
            Light {s?.led?.status ? 'on' : 'off'}
          </button>
        </div>}
        {caps.speedMode !== false && <div>
          <span className="label flex items-center gap-1"><Gauge size={12} />Speed mode</span>
          <div className="flex flex-wrap gap-1">
            {SPEED_MODES.map((m, i) => (
              <button key={m} className={`btn ${s?.position?.speed_mode === i ? 'btn-primary' : ''}`} disabled={disabled} onClick={() => run(() => api.post('/printer/speed', { mode: i }))}>{m}</button>
            ))}
          </div>
        </div>}
      </div>
    </Panel>
  );
}

export function FilamentPanel() {
  const canvas = usePrinter((x) => x.state?.canvas);
  const canOp = useCan();
  const { busy, run } = useAction();
  const trays: any[] = (canvas?.canvas_list ?? []).flatMap((c: any) => (c.tray_list ?? []).map((t: any) => ({ ...t, canvas_id: c.canvas_id })));
  return (
    <Panel title="Filament (Canvas)" icon={<Layers size={18} />} actions={canOp && (
      <button className="btn btn-ghost text-xs" disabled={busy} onClick={() => run(() => api.post('/printer/canvas/refresh'), 'Refreshed')}>Refresh</button>
    )}>
      {trays.length === 0 ? <Empty>No Canvas/AMS data reported by the printer.</Empty> : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {trays.map((t, i) => (
            <div key={i} className="rounded-md bg-raised p-2 text-center text-xs">
              <div className="mx-auto mb-1 h-8 w-8 rounded-full ring-1 ring-line" style={{ background: t.filament_color || '#777' }} />
              <div className="font-medium">{t.filament_type || t.brand || 'Unknown'}</div>
              <div className="text-mute">Slot {(t.tray_id ?? i) + 1}</div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

const KIND_COLOR: Record<string, string> = { error: 'text-bad', print_failed: 'text-bad', print_finished: 'text-ok', print_started: 'text-info', disconnected: 'text-warn', connected: 'text-ok' };
export function EventsPanel() {
  const events = usePrinter((x) => x.events);
  const list = [...events].reverse().slice(0, 40);
  return (
    <Panel title="Events" icon={<Activity size={18} />}>
      {list.length === 0 ? <Empty>No events yet.</Empty> : (
        <ul className="max-h-72 space-y-1 overflow-auto font-mono text-xs">
          {list.map((e, i) => (
            <li key={i} className="flex gap-3"><span className="shrink-0 text-mute">{fmtDate(e.ts).slice(5)}</span><span className={KIND_COLOR[e.kind] ?? ''}>{e.message}</span></li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export { errorMessage };
