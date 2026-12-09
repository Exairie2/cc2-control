import { Link } from 'react-router-dom';
import { can, useAuth } from '../../lib/auth';
import { useCaps, usePrinter, useSelectedInfo } from '../../lib/printer';
import { ControlPanel, ControlsPanel, EventsPanel, FilamentPanel, StatusPanel, TemperaturePanel, WebcamPanel } from './panels';

export default function Dashboard() {
  const user = useAuth((s) => s.user);
  const link = usePrinter((s) => s.link);
  const state = usePrinter((s) => s.state);
  const printers = usePrinter((s) => s.printers);
  const caps = useCaps();
  const sel = useSelectedInfo();
  const hasCamera = !!sel && sel.cameraEnabled !== false && (sel.kind === 'cc2' || !!sel.cameraUrl);
  if (link === 'open' && printers.length === 0) {
    return (
      <div className="mx-auto max-w-xl rounded-lg bg-panel p-6 text-center ring-1 ring-line/60">
        <h2 className="mb-2 text-lg font-semibold">No printer yet</h2>
        <p className="mb-4 text-sm text-mute">Add your Elegoo CC2 (LAN) or a Marlin printer (USB) to get started.</p>
        {can(user, 'admin') ? <Link to="/settings" className="btn btn-primary">Add a printer</Link> : <p className="text-sm text-mute">Ask an admin to add one.</p>}
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1600px] space-y-4">
      {link === 'open' && state && !state.connected && (
        <div className="rounded-lg border border-warn/50 bg-warn/10 p-3 text-sm text-warn">
          The app is not connected to the printer. {can(user, 'admin') ? <>Check <Link to="/settings" className="underline">Settings → Printers</Link> ({state.kind === 'marlin' ? 'USB port and baud rate; the cable must be plugged into the computer running this app' : 'IP and access password'}).</> : 'Ask an admin to check the printer settings.'}
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-1">
          <StatusPanel />
          <ControlPanel />
        </div>
        <div className="space-y-4 xl:col-span-1">
          {hasCamera && <WebcamPanel />}
          <TemperaturePanel />
        </div>
        <div className="space-y-4 xl:col-span-1">
          <ControlsPanel />
          {caps.canvas && <FilamentPanel />}
          <EventsPanel />
        </div>
      </div>
    </div>
  );
}
