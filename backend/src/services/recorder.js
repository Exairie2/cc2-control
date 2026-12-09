import { Event, PrintJob } from '../db/models/index.js';
import { logger } from '../util/log.js';

const log = logger('recorder');

/** Persists events and print jobs coming from every printer in the registry. */
export function attachRecorder(ctx) {
  const open = new Map(); // printer id -> open PrintJob _id
  ctx.on('event', (id, e) => {
    const entry = ctx.get(id);
    Event.create({ printerId: entry?.doc.printerId || '', printerRef: id, ts: e.ts, kind: e.kind, message: e.message, data: e.data })
      .catch((err) => log.warn(err.message));
  });
  ctx.on('job', async (id, j) => {
    try {
      if (j.type === 'start') {
        const entry = ctx.get(id);
        const doc = await PrintJob.create({ printerId: entry?.doc.printerId || '', printerRef: id, filename: j.filename, uuid: j.uuid, startedAt: j.startedAt });
        open.set(id, doc._id);
      } else {
        const jobId = open.get(id);
        const filter = jobId ? { _id: jobId } : { printerRef: id, filename: j.filename, result: 'printing' };
        await PrintJob.findOneAndUpdate(filter, {
          endedAt: j.endedAt, result: j.result, lastLayer: j.lastLayer,
          durationSec: j.durationSec ?? Math.round((j.endedAt - j.startedAt) / 1000),
        }, { sort: { startedAt: -1 } });
        open.delete(id);
      }
    } catch (err) {
      log.warn('job record failed', err.message);
    }
  });
  // a crash mid-print leaves 'printing' rows; close them at startup
  PrintJob.updateMany({ result: 'printing' }, { result: 'failed', endedAt: new Date() }).catch(() => {});
}
