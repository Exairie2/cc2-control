import { Fragment, useEffect, useState } from 'react';
import { Server } from 'lucide-react';
import { api } from '../../lib/api';
import { fmtDuration } from '../../lib/format';
import { usePrinter, useSelectedInfo } from '../../lib/printer';
import { Panel } from '../../components/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function MachinePage() {
  const [info, setInfo] = useState<any>(null);
  const connected = usePrinter((s) => s.state?.connected);
  const sel = useSelectedInfo();
  useEffect(() => { api.get('/system/info').then((r) => setInfo(r.data)).catch(() => {}); }, [connected, sel?.id]);
  const entry = info?.printers?.find((p: any) => p.id === sel?.id);
  const d = entry?.deviceInfo ?? usePrinter.getState().state?.deviceInfo;
  const rows: [string, any][] = [
    ['Model', d?.machine_model], ['Hostname', d?.hostname], sel?.kind === 'marlin' ? ['Connection', `USB ${sel.serialPort ?? ''}${sel.baudRate ? ` @ ${sel.baudRate}` : ' (auto baud)'}`] : ['IP', d?.ip || entry?.ip], ['Serial', d?.sn],
    ['Hardware', d?.hardware_version], ['Protocol', d?.protocol_version],
    ['MCU firmware', d?.software_version?.mcu_version], ['SoC firmware', d?.software_version?.soc_version], ['OTA version', d?.software_version?.ota_version],
  ];
  return (
    <div className="mx-auto grid max-w-5xl gap-4 md:grid-cols-2">
      <Panel title="Printer" icon={<Server size={18} />}>
        <dl className="grid grid-cols-[8rem_1fr] gap-y-1.5 text-sm">
          {rows.map(([k, v]) => (<Fragment key={k}><dt className="text-mute">{k}</dt><dd className="break-all">{v ?? '–'}</dd></Fragment>))}
        </dl>
      </Panel>
      <Panel title="App" icon={<Server size={18} />}>
        <dl className="grid grid-cols-[8rem_1fr] gap-y-1.5 text-sm">
          <dt className="text-mute">Version</dt><dd>{info?.version ?? '–'}</dd>
          <dt className="text-mute">Server Node.js</dt><dd>{info?.node ?? '–'}</dd>
          <dt className="text-mute">Uptime</dt><dd>{fmtDuration(info?.uptime)}</dd>
          <dt className="text-mute">Printer link</dt><dd>{connected ? 'Connected' : 'Disconnected'}</dd>
        </dl>
      </Panel>
    </div>
  );
}
