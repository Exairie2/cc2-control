import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Camera, Clock, FileText, LayoutDashboard, LogOut, Menu, OctagonAlert, Server, Settings, Square, Terminal } from 'lucide-react';
import { api } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { connectRealtime, disconnectRealtime, useCaps, usePrinter } from '../lib/printer';
import { useAction } from '../lib/useAction';
import { Confirm, StatusChip } from './ui';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/webcam', label: 'Webcam', icon: Camera },
  { to: '/history', label: 'History', icon: Clock },
  { to: '/files', label: 'G-Code Files', icon: FileText },
  { to: '/terminal', label: 'Terminal', icon: Terminal, needs: 'terminal' as const },
  { to: '/machine', label: 'Machine', icon: Server },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const { state, link, printers, selectedId, select } = usePrinter();
  const caps = useCaps();
  const selected = printers.find((p) => p.id === selectedId);
  const [confirmEstop, setConfirmEstop] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const { run } = useAction();

  useEffect(() => { connectRealtime(); return disconnectRealtime; }, []);

  const phase = !selected ? { label: link === 'open' ? 'No printer' : 'Connecting…', variant: 'busy' } : !state ? { label: link === 'open' ? 'Waiting…' : 'Connecting…', variant: 'busy' } : state.phase;
  const active = state?.printState === 'printing' || state?.printState === 'paused';

  return (
    <div className="flex h-full">
      {open && <div className="fixed inset-0 z-30 bg-black/50 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col bg-panel ring-1 ring-line/60 transition-transform lg:static lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-14 items-center gap-2 border-b border-line/60 px-4">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-sm font-black text-white">PC</div>
          <span className="text-lg font-semibold tracking-tight">Printer Control</span>
        </div>
        <nav className="flex-1 space-y-0.5 p-2">
          {NAV.filter((n) => !n.needs || caps[n.needs]).map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)}
              className={({ isActive }) => `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium ${isActive ? 'bg-accent/15 text-accent' : 'text-mute hover:bg-raised hover:text-ink'}`}>
              <Icon size={18} />{label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-line/60 p-3 text-xs text-mute">
          <div className="mb-2 flex items-center justify-between">
            <span className="truncate font-medium text-ink">{user?.username}</span>
            <span className="rounded bg-raised px-1.5 py-0.5 uppercase">{user?.role}</span>
          </div>
          <button className="btn btn-ghost w-full justify-start" onClick={async () => { await logout(); nav('/login'); }}><LogOut size={16} />Sign out</button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 bg-panel px-4 ring-1 ring-line/60">
          <button className="btn btn-ghost lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
          {printers.length > 1 ? (
            <select className="input !w-auto max-w-[14rem] !py-1 font-semibold" value={selectedId ?? ''} onChange={(e) => select(e.target.value)} aria-label="Printer">
              {printers.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.kind === 'marlin' ? 'USB' : 'LAN'}){p.connected ? '' : ' – offline'}</option>)}
            </select>
          ) : (
            <h1 className="truncate text-base font-semibold">{selected?.name || 'No printer'}</h1>
          )}
          <StatusChip label={phase.label} variant={phase.variant} />
          {link !== 'open' && <span className="text-xs text-warn">live updates reconnecting…</span>}
          <div className="flex-1" />
          {caps.emergencyStop && can(user, 'operator') && state?.connected && (
            <button className="btn btn-danger" onClick={() => setConfirmEstop(true)} title="Emergency stop (M112)"><OctagonAlert size={14} />E-stop</button>
          )}
          {active && can(user, 'operator') && (
            <button className="btn btn-danger" onClick={() => setConfirmStop(true)}><Square size={14} />Stop print</button>
          )}
        </header>
        <main className="min-h-0 flex-1 overflow-auto p-3 sm:p-5"><Outlet /></main>
      </div>

      {confirmEstop && (
        <Confirm danger title="Emergency stop?" confirmLabel="Emergency stop"
          message="Sends M112. The firmware halts immediately and heaters turn off; the printer must be reset or power-cycled before it responds again."
          onCancel={() => setConfirmEstop(false)}
          onConfirm={async () => { setConfirmEstop(false); await run(() => api.post('/printer/emergency-stop'), 'Emergency stop sent'); }} />
      )}
      {confirmStop && (
        <Confirm danger title="Stop the current print?" confirmLabel="Stop print"
          message="The print is cancelled and cannot be resumed."
          onCancel={() => setConfirmStop(false)}
          onConfirm={async () => { setConfirmStop(false); await run(() => api.post('/printer/print/stop'), 'Stop command accepted'); }} />
      )}
    </div>
  );
}
