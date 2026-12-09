import { FormEvent, useEffect, useRef, useState } from 'react';
import { Terminal as TermIcon } from 'lucide-react';
import { api } from '../../lib/api';
import { can, useAuth } from '../../lib/auth';
import { TermLine, useCaps, usePrinter } from '../../lib/printer';
import { useAction } from '../../lib/useAction';
import { Empty, Panel } from '../../components/ui';

const QUICK = ['M105', 'M114', 'M115', 'M503', 'G28', 'M84'];

export default function TerminalPage() {
  const user = useAuth((s) => s.user);
  const caps = useCaps();
  const pid = usePrinter((s) => s.selectedId);
  const lines = usePrinter((s) => s.terminal);
  const connected = usePrinter((s) => s.state?.connected);
  const [line, setLine] = useState('');
  const hist = useRef<string[]>([]);
  const idx = useRef(-1);
  const box = useRef<HTMLDivElement>(null);
  const { busy, run } = useAction();
  const canOp = can(user, 'operator');

  // backlog (live lines arrive over the websocket)
  useEffect(() => {
    if (!pid || !caps.terminal) return;
    api.get<{ lines: TermLine[] }>('/printer/terminal').then((r) => {
      const st = usePrinter.getState();
      const slot = st.byId[pid];
      if (slot && slot.terminal.length === 0) usePrinter.setState({ byId: { ...st.byId, [pid]: { ...slot, terminal: r.data.lines } }, ...(pid === st.selectedId ? { terminal: r.data.lines } : {}) });
    }).catch(() => {});
  }, [pid, caps.terminal]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [lines.length]);

  async function send(text: string) {
    const t = text.trim();
    if (!t) return;
    hist.current = [t, ...hist.current.filter((h) => h !== t)].slice(0, 50);
    idx.current = -1;
    await run(() => api.post('/printer/gcode', { line: t }));
  }
  const submit = (e: FormEvent) => { e.preventDefault(); const t = line; setLine(''); send(t); };

  if (!caps.terminal) return <Empty>This printer has no G-code terminal. It is available for Marlin (USB) printers.</Empty>;
  return (
    <div className="mx-auto max-w-5xl">
      <Panel title="Terminal" icon={<TermIcon size={18} />} collapsible={false}>
        <div ref={box} className="h-[55vh] overflow-auto rounded-md bg-black/60 p-3 font-mono text-xs leading-5" aria-live="polite">
          {lines.length === 0 ? <span className="text-mute">Nothing yet. Polling traffic (M105/M114) is hidden.</span> : lines.map((l, i) => (
            <div key={i} className={l.dir === 'tx' ? 'text-accent' : /^(Error|!!)/i.test(l.text) ? 'text-bad' : 'text-ink'}>
              <span className="select-none text-mute">{l.dir === 'tx' ? '> ' : '  '}</span>{l.text}
            </div>
          ))}
        </div>
        {canOp && (
          <>
            <form onSubmit={submit} className="mt-3 flex gap-2">
              <input className="input font-mono" value={line} placeholder="G-code, e.g. M503" disabled={!connected} maxLength={200} autoComplete="off" spellCheck={false}
                onChange={(e) => setLine(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp' && hist.current.length) { e.preventDefault(); idx.current = Math.min(idx.current + 1, hist.current.length - 1); setLine(hist.current[idx.current]); }
                  if (e.key === 'ArrowDown') { e.preventDefault(); idx.current = Math.max(idx.current - 1, -1); setLine(idx.current < 0 ? '' : hist.current[idx.current]); }
                }} />
              <button className="btn btn-primary" disabled={busy || !connected || !line.trim()}>Send</button>
            </form>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUICK.map((q) => <button key={q} className="btn !py-1 text-xs" disabled={busy || !connected} onClick={() => send(q)}>{q}</button>)}
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}
