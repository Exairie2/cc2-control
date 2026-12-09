import { Router } from 'express';
import { guard } from '../auth/middleware.js';
import { Event, PrintJob } from '../db/models/index.js';
import { asyncH } from '../util/errors.js';

export default function historyRoutes(ctx) {
  const r = Router();
  // rows written before multi-printer support have no printerRef; they belong to the first printer
  const scope = (req) => {
    const e = ctx.resolve(req);
    return e === ctx.primary() ? { $or: [{ printerRef: e.id }, { printerRef: { $exists: false } }, { printerRef: null }] } : { printerRef: e.id };
  };

  r.get('/history', guard('viewer'), asyncH(async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
    const filter = scope(req);
    if (req.query.result) filter.result = String(req.query.result);
    const [items, total, agg] = await Promise.all([
      PrintJob.find(filter).sort({ startedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      PrintJob.countDocuments(filter),
      PrintJob.aggregate([{ $match: filter }, { $group: { _id: '$result', n: { $sum: 1 }, sec: { $sum: { $ifNull: ['$durationSec', 0] } } } }]),
    ]);
    const stats = { total: 0, hours: 0, completed: 0, canceled: 0, failed: 0 };
    for (const a of agg) {
      stats.total += a.n;
      stats.hours += a.sec / 3600;
      if (a._id in stats) stats[a._id] = a.n;
    }
    stats.hours = Math.round(stats.hours * 10) / 10;
    res.json({ items, total, page, limit, stats });
  }));

  r.get('/history/printer', guard('viewer'), asyncH(async (req, res) => {
    const d = await ctx.resolve(req).driver.printerHistory();
    res.json({ history: d.history_task_list ?? [] });
  }));

  r.get('/events', guard('viewer'), asyncH(async (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
    res.json({ events: await Event.find(scope(req)).sort({ ts: -1 }).limit(limit).lean() });
  }));

  return r;
}
