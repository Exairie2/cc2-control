import { Link } from 'react-router-dom';
import { can, useAuth } from '../../lib/auth';
import { usePrinter } from '../../lib/printer';
import { ControlPanel, ControlsPanel, EventsPanel, FilamentPanel, StatusPanel, TemperaturePanel, WebcamPanel } from './panels';

export default function Dashboard() {
  const user = useAuth((s) => s.user);
  const link = usePrinter((s) => s.link);
  const state = usePrinter((s) => s.state);
  return (
    <div className="mx-auto max-w-[1600px] space-y-4">
      {link === 'open' && state && !state.connected && (
        <div className="rounded-lg border border-warn/50 bg-warn/10 p-3 text-sm text-warn">
          The app is not connected to the printer. {can(user, 'admin') ? <>Check <Link to="/settings" className="underline">Settings → Printer</Link> (IP and access password).</> : 'Ask an admin to check the printer settings.'}
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-1">
          <StatusPanel />
          <ControlPanel />
        </div>
        <div className="space-y-4 xl:col-span-1">
          <WebcamPanel />
          <TemperaturePanel />
        </div>
        <div className="space-y-4 xl:col-span-1">
          <ControlsPanel />
          <FilamentPanel />
          <EventsPanel />
        </div>
      </div>
    </div>
  );
}
