import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { fmtDate, fmtDuration } from '../../lib/format';
import { usePrinter } from '../../lib/printer';
import { Empty, Panel } from '../../components/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
const RESULT: Record<string, string> = { completed: 'text-ok', canceled: 'text-warn', failed: 'text-bad', printing: 'text-info' };

export default function HistoryPage() {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState('');
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const pid = usePrinter((s) => s.selectedId);
  useEffect(() => { setPage(1); }, [pid]);
  useEffect(() => {
    setError('');
    api.get('/history', { params: { page, limit: 20, result: result || undefined } }).then((r) => setData(r.data)).catch((e) => setError(errorMessage(e)));
  }, [page, result, pid]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const st = data?.stats;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {st && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[['Prints', st.total], ['Hours printed', st.hours], ['Completed', st.completed], ['Canceled / failed', st.canceled + st.failed]].map(([l, v]) => (
            <div key={l as string} className="rounded-lg bg-panel p-4 ring-1 ring-line/60"><div className="text-2xl font-semibold">{v}</div><div className="text-xs text-mute">{l}</div></div>
          ))}
        </div>
      )}
      <Panel title="Print history" icon={<Clock size={18} />} collapsible={false} actions={(
        <select className="input !w-auto !py-1" value={result} onChange={(e) => { setResult(e.target.value); setPage(1); }} aria-label="Filter by result">
          <option value="">All results</option><option value="completed">Completed</option><option value="canceled">Canceled</option><option value="failed">Failed</option>
        </select>
      )}>
        {error ? <Empty>{error}</Empty> : !data ? <Empty>Loading…</Empty> : data.items.length === 0 ? <Empty>No prints recorded yet. Jobs are recorded while this app is running.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-mute"><tr><th className="py-2 pr-3">File</th><th className="pr-3">Started</th><th className="pr-3">Duration</th><th>Result</th></tr></thead>
              <tbody className="divide-y divide-line/60">
                {data.items.map((j: any) => (
                  <tr key={j._id}><td className="max-w-[18rem] truncate py-2 pr-3" title={j.filename}>{j.filename}</td><td className="whitespace-nowrap pr-3">{fmtDate(j.startedAt)}</td><td className="pr-3">{fmtDuration(j.durationSec)}</td><td className={`font-medium capitalize ${RESULT[j.result] ?? ''}`}>{j.result}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && pages > 1 && (
          <div className="mt-3 flex items-center justify-end gap-2 text-sm">
            <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>Prev</button>
            <span className="text-mute">{page} / {pages}</span>
            <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </Panel>
    </div>
  );
}
