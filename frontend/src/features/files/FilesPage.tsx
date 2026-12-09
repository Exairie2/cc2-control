import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Play, RefreshCw, Upload } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { can, useAuth } from '../../lib/auth';
import { fmtBytes, fmtDate } from '../../lib/format';
import { usePrinter } from '../../lib/printer';
import { toast } from '../../lib/toast';
import { useAction } from '../../lib/useAction';
import { Empty, Field, Modal, Panel } from '../../components/ui';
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
  useEffect(() => { if (connected) load(); }, [connected, load]);

  async function upload(file: File) {
    if (!/\.gcode$/i.test(file.name)) return toast.error('Only .gcode files can be uploaded');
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
            <input ref={input} type="file" accept=".gcode" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <button className="btn btn-primary" disabled={progress !== null || !connected} onClick={() => input.current?.click()}><Upload size={16} />Upload</button>
          </>}
          <button className="btn" onClick={load} disabled={loading || !connected} aria-label="Refresh"><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      )}>
        {progress !== null && <div className="mb-3 h-2 overflow-hidden rounded bg-raised"><div className="h-full bg-accent transition-all" style={{ width: `${progress}%` }} /></div>}
        {!connected ? <Empty>Printer is not connected.</Empty>
          : error ? <Empty>{error}</Empty>
          : !files ? <Empty>Loading…</Empty>
          : files.length === 0 ? <Empty>No files on the printer.</Empty> : (
            <ul className="divide-y divide-line/60">
              {files.map((f) => {
                const n = nameOf(f);
                return (
                  <li key={n} className="flex items-center gap-3 py-2">
                    <Thumb name={n} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium" title={n}>{n}</p>
                      <p className="text-xs text-mute">{[f.size != null && fmtBytes(f.size), (f.create_time ?? f.modified) != null && fmtDate(f.create_time ?? f.modified)].filter(Boolean).join(' · ')}</p>
                    </div>
                    {canOp && <button className="btn btn-primary" disabled={printState !== 'idle'} onClick={() => setStartFile(n)}><Play size={14} />Print</button>}
                  </li>
                );
              })}
            </ul>
          )}
      </Panel>
      {startFile && <StartDialog file={startFile} busy={busy} onClose={() => setStartFile(null)} onStart={async (o) => { await run(() => api.post('/printer/print/start', { filename: startFile, ...o }), 'Print started'); setStartFile(null); }} />}
    </div>
  );
}

function StartDialog({ file, onClose, onStart, busy }: { file: string; onClose: () => void; onStart: (o: any) => void; busy: boolean }) {
  const [plate, setPlate] = useState<'textured' | 'smooth'>('textured');
  const [timelapse, setTimelapse] = useState(false);
  const [bedlevelForce, setBed] = useState(true);
  return (
    <Modal title="Start print" onClose={onClose}>
      <div className="space-y-4">
        <p className="break-all text-sm font-medium">{file}</p>
        <Field label="Build plate">
          <select className="input" value={plate} onChange={(e) => setPlate(e.target.value as any)}>
            <option value="textured">Textured (A)</option><option value="smooth">Smooth (B)</option>
          </select>
        </Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bedlevelForce} onChange={(e) => setBed(e.target.checked)} />Force bed levelling</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={timelapse} onChange={(e) => setTimelapse(e.target.checked)} />Record timelapse</label>
        <p className="rounded-md bg-warn/10 p-2 text-xs text-warn">Watch the first layer. Starting prints from LAN tools can be less reliable than from the printer itself.</p>
        <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={() => onStart({ plate, timelapse, bedlevelForce })}>Start print</button></div>
      </div>
    </Modal>
  );
}
