import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Play, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { can, useAuth } from '../../lib/auth';
import { fmtBytes, fmtDate } from '../../lib/format';
import { useCaps, usePrinter } from '../../lib/printer';
import { toast } from '../../lib/toast';
import { useAction } from '../../lib/useAction';
import { Confirm, Empty, Field, Modal, Panel } from '../../components/ui';
import { thumbSrc } from '../dashboard/panels';

/* eslint-disable @typescript-eslint/no-explicit-any */
const nameOf = (f: any): string => f.file_name || f.filename || f.name || String(f);

function Thumb({ name }: { name: string }) {
  const [src, setSrc] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      api.get('/files/thumbnail', { params: { filename: name } }).then((r) => live && setSrc(thumbSrc(r.data.thumbnail))).catch(() => {});
    });
    io.observe(el);
    return () => { live = false; io.disconnect(); };
  }, [name]);
  return <div ref={ref} className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded bg-raised">{src ? <img src={src} alt="" className="h-full w-full object-contain" /> : <FileText size={18} className="text-mute" />}</div>;
}

export default function FilesPage() {
  const user = useAuth((s) => s.user);
  const printState = usePrinter((s) => s.state?.printState);
  const connected = usePrinter((s) => s.state?.connected);
  const pid = usePrinter((s) => s.selectedId);
  const kind = usePrinter((s) => s.state?.kind);
  const caps = useCaps();
  const exts = caps.uploadExts ?? ['.gcode'];
  const [del, setDel] = useState<string[] | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const canOp = can(user, 'operator');
  const [files, setFiles] = useState<any[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [startFile, setStartFile] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [printAfter, setPrintAfter] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setFiles((await api.get('/files')).data.files); }
    catch (e) { setError(errorMessage(e)); setFiles(null); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { setFiles(null); setSel(new Set()); setQ(''); if (connected) load(); }, [connected, pid, load]);
  const shown = (files ?? []).filter((f) => nameOf(f).toLowerCase().includes(q.trim().toLowerCase()));
  const shownNames = shown.map(nameOf);
  const selShown = shownNames.filter((n) => sel.has(n)); // only what is visible can be bulk-deleted
  const allSel = shownNames.length > 0 && shownNames.every((n) => sel.has(n));
  const toggle = (n: string) => setSel((x) => { const y = new Set(x); if (y.has(n)) y.delete(n); else y.add(n); return y; });
  const toggleAll = () => setSel((x) => { const y = new Set(x); for (const n of shownNames) { if (allSel) y.delete(n); else y.add(n); } return y; });
  const canDelete = canOp && !!caps.deleteFiles;
  async function deleteMany(names: string[]) {
    try {
      const { data } = await api.post<{ deleted: string[]; failed: { name: string; error: string }[] }>('/files/delete', { filenames: names });
      if (data.deleted.length) toast.ok(`Deleted ${data.deleted.length} file${data.deleted.length > 1 ? 's' : ''}`);
      for (const f of data.failed.slice(0, 3)) toast.error(`${f.name}: ${f.error}`);
    } catch (e) { toast.error(errorMessage(e)); }
    setSel(new Set());
    load();
  }

  async function upload(file: File) {
    if (!exts.some((e) => file.name.toLowerCase().endsWith(e))) return toast.error(`Only ${exts.join(', ')} files can be uploaded`);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('print', String(printAfter));
    setProgress(0);
    try {
      await api.post('/files/upload', fd, { timeout: 0, onUploadProgress: (e) => setProgress(e.total ? Math.round((e.loaded / e.total) * 100) : null) });
      toast.ok(printAfter ? 'Uploaded and print started' : 'Uploaded');
      load();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setProgress(null); if (input.current) input.current.value = ''; }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Panel title="G-Code Files" icon={<FileText size={18} />} collapsible={false} actions={(
        <div className="flex items-center gap-2">
          {canOp && <>
            <label className="flex items-center gap-1.5 text-xs text-mute"><input type="checkbox" checked={printAfter} onChange={(e) => setPrintAfter(e.target.checked)} />Print after upload</label>
            <input ref={input} type="file" accept={exts.join(",")} hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <button className="btn btn-primary" disabled={progress !== null || !connected} onClick={() => input.current?.click()}><Upload size={16} />Upload</button>
          </>}
          <button className="btn" onClick={load} disabled={loading || !connected} aria-label="Refresh"><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      )}>
        {progress !== null && <div className="mb-3 h-2 overflow-hidden rounded bg-raised"><div className="h-full bg-accent transition-all" style={{ width: `${progress}%` }} /></div>}
        {!connected ? <Empty>Printer is not connected.</Empty>
          : error ? <Empty>{error}</Empty>
          : !files ? <Empty>Loading…</Empty>
          : files.length === 0 ? <Empty>No files yet. Upload a G-code file, or send one from your slicer.</Empty> : (
            <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[12rem] flex-1">
                <Search size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mute" />
                <input className="input !pl-8" type="search" placeholder="Search files by name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search files" />
              </div>
              {canDelete && (
                <>
                  <label className="flex items-center gap-1.5 text-xs text-mute"><input type="checkbox" checked={allSel} onChange={toggleAll} disabled={shown.length === 0} />Select all{q ? ' shown' : ''}</label>
                  <button className="btn btn-danger" disabled={selShown.length === 0} onClick={() => setDel(selShown)}><Trash2 size={14} />Delete{selShown.length ? ` (${selShown.length})` : ''}</button>
                </>
              )}
            </div>
            {shown.length === 0 && <Empty>No files match “{q}”.</Empty>}
            <ul className="divide-y divide-line/60">
              {shown.map((f) => {
                const n = nameOf(f);
                return (
                  <li key={n} className="flex items-center gap-3 py-2">
                    {canDelete && <input type="checkbox" checked={sel.has(n)} onChange={() => toggle(n)} aria-label={`Select ${n}`} />}
                    {caps.thumbnails !== false ? <Thumb name={n} /> : <div className="grid h-12 w-12 shrink-0 place-items-center rounded bg-raised"><FileText size={18} className="text-mute" /></div>}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium" title={n}>{n}</p>
                      <p className="text-xs text-mute">{[f.size != null && fmtBytes(f.size), (f.create_time ?? f.modified) != null && fmtDate(f.create_time ?? f.modified)].filter(Boolean).join(' · ')}</p>
                    </div>
                    {canOp && <button className="btn btn-primary" disabled={printState !== 'idle'} onClick={() => (kind === 'marlin' ? run(() => api.post('/printer/print/start', { filename: n }), 'Print started') : setStartFile(n))}><Play size={14} />Print</button>}
                    {canOp && caps.deleteFiles && <button className="btn btn-ghost text-bad" onClick={() => setDel([n])} aria-label={`Delete ${n}`}><Trash2 size={16} /></button>}
                  </li>
                );
              })}
            </ul>
            </>
          )}
      </Panel>
      {del && <Confirm danger title={del.length > 1 ? `Delete ${del.length} files?` : 'Delete file?'} confirmLabel="Delete"
        message={del.length > 1 ? <>Permanently delete {del.length} selected files from this printer's storage? This cannot be undone.</> : <>Delete <b>{del[0]}</b> from this printer's storage?</>}
        onCancel={() => setDel(null)} onConfirm={async () => { const names = del; setDel(null); await deleteMany(names); }} />}
      {startFile && <StartDialog file={startFile} busy={busy} onClose={() => setStartFile(null)} onStart={async (o) => { await run(() => api.post('/printer/print/start', { filename: startFile, ...o }), 'Print started'); setStartFile(null); }} />}
    </div>
  );
}

function StartDialog({ file, onClose, onStart, busy }: { file: string; onClose: () => void; onStart: (o: any) => void; busy: boolean }) {
  const canvas = usePrinter((x) => x.state?.canvas);
  const trays: any[] = (canvas?.canvas_list ?? []).flatMap((c: any) => (c.tray_list ?? []).map((t: any) => ({ ...t, canvas_id: c.canvas_id ?? 0 })));
  const [plate, setPlate] = useState<'textured' | 'smooth'>('textured');
  const [timelapse, setTimelapse] = useState(false);
  const [bedlevelForce, setBed] = useState(true);
  // "canvasId:trayId" of the chosen filament; defaults to the first loaded slot
  const keyOf = (t: any, i: number) => `${t.canvas_id}:${t.tray_id ?? i}`;
  const [tray, setTray] = useState<string>(trays.length ? keyOf(trays[0], 0) : '');
  const label = (t: any) => [t.filament_type || t.brand || 'Unknown', t.filament_name].filter(Boolean).join(' ');
  return (
    <Modal title="Start print" onClose={onClose}>
      <div className="space-y-4">
        <p className="break-all text-sm font-medium">{file}</p>
        {trays.length > 0 && (
          <div>
            <span className="label">Filament</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Filament">
              {trays.map((t, i) => {
                const k = keyOf(t, i);
                return (
                  <button key={k} type="button" role="radio" aria-checked={tray === k} onClick={() => setTray(k)}
                    className={`rounded-md p-2 text-center text-xs ring-1 transition ${tray === k ? 'bg-accent/15 ring-accent' : 'bg-raised ring-line hover:ring-mute'}`}>
                    <span className="mx-auto mb-1 block h-7 w-7 rounded-full ring-1 ring-line" style={{ background: t.filament_color || '#777' }} />
                    <span className="block truncate font-medium">{label(t)}</span>
                    <span className="text-mute">Slot {(t.tray_id ?? i) + 1}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <Field label="Build plate">
          <select className="input" value={plate} onChange={(e) => setPlate(e.target.value as any)}>
            <option value="textured">Textured (A)</option><option value="smooth">Smooth (B)</option>
          </select>
        </Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bedlevelForce} onChange={(e) => setBed(e.target.checked)} />Force bed levelling</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={timelapse} onChange={(e) => setTimelapse(e.target.checked)} />Record timelapse</label>
        <p className="rounded-md bg-warn/10 p-2 text-xs text-warn">Watch the first layer. Starting prints from LAN tools can be less reliable than from the printer itself.</p>
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => {
            const [c, t] = tray ? tray.split(':').map(Number) : [undefined, undefined];
            onStart({ plate, timelapse, bedlevelForce, ...(c !== undefined ? { canvasId: c, trayId: t } : {}) });
          }}>Start print</button>
        </div>
      </div>
    </Modal>
  );
}
