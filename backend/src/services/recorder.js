import { Event, PrintJob } from '../db/models/index.js';
import { logger } from '../util/log.js';

const log = logger('recorder');

/** Persists events and print jobs coming from the printer manager. */
export function attachRecorder(ctx) {
  const pid = () => ctx.printer?.printerId || '';
  ctx.manager.on('event', (e) => {
    Event.create({ printerId: pid(), ts: e.ts, kind: e.kind, message: e.message, data: e.data }).catch((err) => log.warn(err.message));
  });
  let openJobId = null;
  ctx.manager.on('job', async (j) => {
    try {
      if (j.type === 'start') {
        const doc = await PrintJob.create({ printerId: pid(), filename: j.filename, uuid: j.uuid, startedAt: j.startedAt });
        openJobId = doc._id;
      } else {
        const filter = openJobId ? { _id: openJobId } : { filename: j.filename, result: 'printing' };
        await PrintJob.findOneAndUpdate(filter, {
          endedAt: j.endedAt, result: j.result, lastLayer: j.lastLayer,
          durationSec: j.durationSec ?? Math.round((j.endedAt - j.startedAt) / 1000),
        }, { sort: { startedAt: -1 } });
        openJobId = null;
      }
    } catch (err) {
      log.warn('job record failed', err.message);
    }
  });
  // a crash mid-print leaves 'printing' rows; close them at startup
  PrintJob.updateMany({ result: 'printing' }, { result: 'failed', endedAt: new Date() }).catch(() => {});
}
