import { ReactNode, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { useToasts } from '../lib/toast';

export function Panel({ title, icon, actions, children, collapsible = true, className = '' }: {
  title: string; icon?: ReactNode; actions?: ReactNode; children: ReactNode; collapsible?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className={`rounded-lg bg-panel shadow-sm ring-1 ring-line/60 ${className}`}>
      <header className="flex items-center gap-2 border-b border-line/60 px-4 py-2.5">
        <span className="text-accent">{icon}</span>
        <h2 className="flex-1 text-sm font-semibold tracking-wide">{title}</h2>
        {actions}
        {collapsible && (
          <button className="rounded p-1 text-mute hover:bg-raised" onClick={() => setOpen(!open)} aria-label={open ? 'Collapse' : 'Expand'}>
            <ChevronDown size={16} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
          </button>
        )}
      </header>
      {open && <div className="p-4">{children}</div>}
    </section>
  );
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div className={`max-h-[90vh] w-full overflow-auto rounded-lg bg-panel shadow-xl ring-1 ring-line ${wide ? 'max-w-2xl' : 'max-w-md'}`} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="flex items-center justify-between border-b border-line/60 px-4 py-3">
          <h3 className="font-semibold">{title}</h3>
          <button className="rounded p-1 text-mute hover:bg-raised" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

export function Confirm({ title, message, confirmLabel = 'Confirm', danger = false, onConfirm, onCancel }: {
  title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="space-y-4">
        <div className="text-sm text-mute">{message}</div>
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </Modal>
  );
}

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  const color = { ok: 'border-ok', error: 'border-bad', info: 'border-info' } as const;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className={`pointer-events-auto flex items-start gap-2 rounded-md border-l-4 bg-raised px-3 py-2 text-sm shadow-lg ${color[t.kind]}`} role="status">
          <span className="flex-1 break-words">{t.text}</span>
          <button onClick={() => dismiss(t.id)} className="text-mute hover:text-ink" aria-label="Dismiss"><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="relative h-5 w-full overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full bg-accent transition-all duration-500" style={{ width: `${v}%` }} />
      <span className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-white mix-blend-normal drop-shadow">{label ?? `${v.toFixed(0)}%`}</span>
    </div>
  );
}

const VARIANTS: Record<string, string> = {
  idle: 'bg-raised text-ink', printing: 'bg-ok/20 text-ok', paused: 'bg-warn/20 text-warn',
  pausing: 'bg-warn/20 text-warn animate-pulse', busy: 'bg-info/20 text-info', error: 'bg-bad/20 text-bad',
};
export const StatusChip = ({ label, variant }: { label: string; variant: string }) => (
  <span className={`chip ${VARIANTS[variant] ?? VARIANTS.idle}`}><span className="h-2 w-2 rounded-full bg-current" />{label}</span>
);

export const Empty = ({ children }: { children: ReactNode }) => <p className="py-6 text-center text-sm text-mute">{children}</p>;

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-mute">{hint}</span>}
    </label>
  );
}
