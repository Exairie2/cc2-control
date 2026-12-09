import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../services/audit.js';
import { guard } from '../auth/middleware.js';
import { PrinterManager } from '../printer/manager.js';
import { asyncH, HttpError } from '../util/errors.js';

const ip = z.string().trim().regex(/^[a-zA-Z0-9.\-:]{3,100}$/, 'invalid host/IP');

export default function printerRoutes(ctx) {
  const r = Router();
  const m = ctx.manager;

  r.get('/printer', guard('viewer'), (_req, res) => {
    res.json({ printer: ctx.publicPrinter(), connected: m.state.connected, running: m.running });
  });

  r.put('/printer', guard('admin'), asyncH(async (req, res) => {
    const body = z.object({
      name: z.string().trim().min(1).max(60).optional(),
      ip: ip.optional(),
      mqttUsername: z.string().trim().min(1).max(60).optional(),
      password: z.string().min(1).max(200).optional(),
      transport: z.enum(['tcp', 'ws']).optional(),
      cameraEnabled: z.boolean().optional(),
      cameraPort: z.number().int().min(1).max(65535).optional(),
      printDefaults: z.object({
        plate: z.enum(['textured', 'smooth']).optional(),
        timelapse: z.boolean().optional(),
        bedlevelForce: z.boolean().optional(),
      }).optional(),
    }).parse(req.body);
    await ctx.savePrinter(body);
    await audit(req, 'printer.update', body.ip || '');
    res.json({ printer: ctx.publicPrinter() });
  }));

  r.post('/printer/test', guard('admin'), asyncH(async (req, res) => {
    const body = z.object({
      ip, password: z.string().optional(), mqttUsername: z.string().default('elegoo'),
      transport: z.enum(['tcp', 'ws']).default('tcp'),
    }).parse(req.body);
    const password = body.password || (ctx.printer ? PrinterManager.fromDoc(ctx.printer).password : '');
    if (!password) throw new HttpError(400, 'Password is required');
    const printerId = await PrinterManager.discover({ ip: body.ip, username: body.mqttUsername, password, transport: body.transport });
    res.json({ ok: true, printerId });
  }));

  r.get('/printer/state', guard('viewer'), (_req, res) => res.json(m.state.snapshot()));

  const cmd = (path, fn, action, role = 'operator') =>
    r.post(path, guard(role), asyncH(async (req, res) => {
      await fn(req.body ?? {}, req);
      await audit(req, action, JSON.stringify(req.body ?? {}));
      res.json({ ok: true });
    }));

  cmd('/printer/print/pause', () => m.pause(), 'print.pause');
  cmd('/printer/print/resume', () => m.resume(), 'print.resume');
  cmd('/printer/print/stop', () => m.stopPrint(), 'print.stop');
  cmd('/printer/led', (b) => m.setLed(z.object({ on: z.boolean() }).parse(b).on), 'printer.led');
  cmd('/printer/fan', (b) => {
    const { name, speed } = z.object({ name: z.enum(['fan', 'aux_fan', 'box_fan']), speed: z.number().int().min(0).max(255) }).parse(b);
    return m.setFan(name, speed);
  }, 'printer.fan');
  cmd('/printer/speed', (b) => m.setSpeedMode(z.object({ mode: z.number().int().min(0).max(3) }).parse(b).mode), 'printer.speed');
  cmd('/printer/home', (b) => m.home(z.object({ axes: z.string().regex(/^[xyz]{1,3}$/i) }).parse(b).axes.toLowerCase()), 'printer.home');
  cmd('/printer/jog', (b) => {
    const { axis, distance } = z.object({ axis: z.enum(['x', 'y', 'z']), distance: z.number().finite().refine((d) => d !== 0 && Math.abs(d) <= 100) }).parse(b);
    return m.jog(axis, distance);
  }, 'printer.jog');
  cmd('/printer/canvas/auto-refill', (b) => m.setAutoRefill(z.object({ enabled: z.boolean() }).parse(b).enabled), 'printer.autorefill');
  cmd('/printer/canvas/refresh', () => m.refreshCanvas(), 'printer.canvas_refresh');

  r.post('/printer/print/start', guard('operator'), asyncH(async (req, res) => {
    const b = z.object({
      filename: z.string().min(1).max(200), storage: z.string().default('local'),
      plate: z.enum(['textured', 'smooth']).optional(), timelapse: z.boolean().optional(),
      bedlevelForce: z.boolean().optional(), canvasId: z.number().int().optional(),
      trayId: z.number().int().optional(), slot: z.number().int().optional(),
    }).parse(req.body);
    const d = ctx.printer?.printDefaults?.toObject?.() ?? {};
    await m.startPrint({ ...d, ...b });
    await audit(req, 'print.start', b.filename);
    res.json({ ok: true });
  }));

  return r;
}
