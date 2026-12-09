import dayjs from 'dayjs';
import duration from 'dayjs/plugin/duration';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(duration);
dayjs.extend(relativeTime);
export { dayjs };

export function fmtDuration(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '–';
  const d = dayjs.duration(Math.round(sec), 'seconds');
  const h = Math.floor(d.asHours());
  const m = d.minutes();
  const s = d.seconds();
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export const fmtTemp = (n?: number | null) => (n == null ? '–' : `${n.toFixed(1)}°C`);
/** Accepts ISO strings, Dates, or epoch seconds/milliseconds. */
export const fmtDate = (d?: string | Date | number | null) => {
  if (d == null || d === '') return '–';
  const v = typeof d === 'number' && d < 1e11 ? d * 1000 : d;
  return dayjs(v).format('YYYY-MM-DD HH:mm');
};
export const fromNow = (d?: string | Date | null) => (d ? dayjs(d).fromNow() : '–');
export function fmtBytes(n?: number | null): string {
  if (n == null) return '–';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
