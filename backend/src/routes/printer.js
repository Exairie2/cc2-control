import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../services/audit.js';
import { guard } from '../auth/middleware.js';
import { asyncH } from '../util/errors.js';

/** Per-printer control. The printer is chosen by the X-Printer-Id header (or ?printer=), default: first. */
export default function printerRoutes(ctx) {
  const r = Router();
  const drv = (req) => ctx.resolve(req).driver;

  r.get('/printer/state', guard('viewer'), (req, res) => res.json(drv(req).state.snapshot()));

  const cmd = (path, fn, action, role = 'operator') =>
    r.post(path, guard(role), asyncH(async (req, res) => {
      const e = ctx.resolve(req);
      await fn(e.driver, req.body ?? {}, e);
      await audit(req, action, JSON.stringify({ printer: e.doc.name, ...(req.body ?? {}) }));
      res.json({ ok: true });
    }));

  cmd('/printer/print/pause', (m) => m.pause(), 'print.pause');
  cmd('/printer/print/resume', (m) => m.resume(), 'print.resume');
  cmd('/printer/print/stop', (m) => m.stopPrint(), 'print.stop');
  cmd('/printer/led', (m, b) => m.setLed(z.object({ on: z.boolean() }).parse(b).on), 'printer.led');
  cmd('/printer/fan', (m, b) => {
    const { name, speed } = z.object({ name: z.enum(['fan', 'aux_fan', 'box_fan']), speed: z.number().int().min(0).max(255) }).parse(b);
    return m.setFan(name, speed);
  }, 'printer.fan');
  cmd('/printer/speed', (m, b) => m.setSpeedMode(z.object({ mode: z.number().int().min(0).max(3) }).parse(b).mode), 'printer.speed');
  cmd('/printer/home', (m, b) => m.home(z.object({ axes: z.string().regex(/^[xyz]{1,3}$/i) }).parse(b).axes.toLowerCase()), 'printer.home');
  cmd('/printer/jog', (m, b) => {
    const { axis, distance } = z.object({ axis: z.enum(['x', 'y', 'z']), distance: z.number().finite().refine((d) => d !== 0 && Math.abs(d) <= 100) }).parse(b);
    return m.jog(axis, distance);
  }, 'printer.jog');
  cmd('/printer/temperature', (m, b) => {
    const t = z.object({ nozzle: z.number().min(0).max(300).optional(), bed: z.number().min(0).max(120).optional() })
      .refine((v) => v.nozzle !== undefined || v.bed !== undefined, 'nozzle or bed is required').parse(b);
    return m.setTemperature(t);
  }, 'printer.temperature');
  cmd('/printer/canvas/auto-refill', (m, b) => m.setAutoRefill(z.object({ enabled: z.boolean() }).parse(b).enabled), 'printer.autorefill');
  cmd('/printer/canvas/refresh', (m) => m.refreshCanvas(), 'printer.canvas_refresh');
  cmd('/printer/emergency-stop', (m) => m.emergencyStop(), 'printer.emergency_stop');

  r.post('/printer/gcode', guard('operator'), asyncH(async (req, res) => {
    const { line } = z.object({ line: z.string().trim().min(1).max(200) }).parse(req.body);
    const e = ctx.resolve(req);
    const lines = await e.driver.sendRaw(line);
    await audit(req, 'printer.gcode', line, { printer: e.doc.name });
    res.json({ ok: true, lines });
  }));

  r.get('/printer/terminal', guard('viewer'), (req, res) => {
    const d = drv(req);
    res.json({ lines: d.terminal ?? [] });
  });

  r.post('/printer/print/start', guard('operator'), asyncH(async (req, res) => {
    const b = z.object({
      filename: z.string().min(1).max(200), storage: z.string().default('local'),
      plate: z.enum(['textured', 'smooth']).optional(), timelapse: z.boolean().optional(),
      bedlevelForce: z.boolean().optional(), canvasId: z.number().int().optional(),
      trayId: z.number().int().optional(), slot: z.number().int().optional(),
    }).parse(req.body);
    const e = ctx.resolve(req);
    await e.driver.startPrint(e.doc.kind === 'marlin' ? { filename: b.filename } : { ...e.printDefaults(), ...b });
    await audit(req, 'print.start', b.filename, { printer: e.doc.name });
    res.json({ ok: true });
  }));

  return r;
}
