import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../services/audit.js';
import { guard } from '../auth/middleware.js';
import { PrinterManager } from '../printer/manager.js';
import { asyncH, HttpError } from '../util/errors.js';

const host = z.string().trim().regex(/^[a-zA-Z0-9.\-:]{3,100}$/, 'invalid host/IP');
const gcodeBlock = z.string().max(500);
const printDefaults = z.object({
  plate: z.enum(['textured', 'smooth']).optional(), timelapse: z.boolean().optional(), bedlevelForce: z.boolean().optional(),
}).optional();

const common = {
  name: z.string().trim().min(1).max(60).optional(),
  cameraEnabled: z.boolean().optional(),
  cameraPort: z.number().int().min(1).max(65535).optional(),
  cameraUrl: z.string().trim().max(300).refine((u) => u === '' || /^https?:\/\//i.test(u), 'must be an http(s) URL').optional(),
};
const cc2 = z.object({
  ...common, kind: z.literal('cc2').default('cc2'), ip: host.optional(), mqttUsername: z.string().trim().min(1).max(60).optional(),
  password: z.string().min(1).max(200).optional(), transport: z.enum(['tcp', 'ws']).optional(), printDefaults,
});
const marlin = z.object({
  ...common, kind: z.literal('marlin'), serialPort: z.string().trim().min(1).max(200).optional(),
  baudRate: z.number().int().refine((b) => b === 0 || (b >= 9600 && b <= 2_000_000), 'invalid baud rate').optional(),
  cancelGcode: gcodeBlock.optional(), pauseGcode: gcodeBlock.optional(), resumeGcode: gcodeBlock.optional(),
});

export default function printersRoutes(ctx) {
  const r = Router();

  r.get('/printers', guard('viewer'), (_req, res) => res.json({ printers: ctx.publicList() }));

  r.get('/printers/serial-ports', guard('admin'), asyncH(async (_req, res) => {
    const { SerialPort } = await import('serialport');
    const ports = await SerialPort.list();
    res.json({ ports: ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer, vendorId: p.vendorId, productId: p.productId, serialNumber: p.serialNumber })) });
  }));

  r.post('/printers', guard('admin'), asyncH(async (req, res) => {
    const kind = req.body?.kind === 'marlin' ? 'marlin' : 'cc2';
    const body = (kind === 'marlin' ? marlin : cc2).parse({ ...req.body, kind });
    if (kind === 'cc2' && (!body.ip || !body.password)) throw new HttpError(400, 'IP address and access code are required');
    if (kind === 'marlin' && !body.serialPort) throw new HttpError(400, 'Serial port is required');
    const entry = await ctx.upsert(null, { ...body, name: body.name || (kind === 'marlin' ? 'Marlin printer' : 'Elegoo CC2') });
    await audit(req, 'printer.create', `${kind}:${entry.doc.name}`);
    res.status(201).json({ printer: ctx.publicPrinter(entry) });
  }));

  r.put('/printers/:id', guard('admin'), asyncH(async (req, res) => {
    const e = ctx.get(req.params.id);
    if (!e) throw new HttpError(404, 'Unknown printer');
    const body = (e.doc.kind === 'marlin' ? marlin : cc2).parse({ ...req.body, kind: e.doc.kind });
    const entry = await ctx.upsert(req.params.id, body);
    await audit(req, 'printer.update', entry.doc.name);
    res.json({ printer: ctx.publicPrinter(entry) });
  }));

  r.delete('/printers/:id', guard('admin'), asyncH(async (req, res) => {
    const e = ctx.get(req.params.id);
    if (!e) throw new HttpError(404, 'Unknown printer');
    const name = e.doc.name;
    await ctx.remove(req.params.id);
    await audit(req, 'printer.delete', name);
    res.json({ ok: true });
  }));

  r.post('/printers/:id/reconnect', guard('operator'), asyncH(async (req, res) => {
    const e = ctx.get(req.params.id);
    if (!e) throw new HttpError(404, 'Unknown printer');
    await ctx._startLink(e);
    res.json({ ok: true });
  }));

  /** Test CC2 credentials before saving (not applicable to USB printers). */
  r.post('/printers/test', guard('admin'), asyncH(async (req, res) => {
    const body = z.object({
      ip: host, password: z.string().optional(), mqttUsername: z.string().default('elegoo'),
      transport: z.enum(['tcp', 'ws']).default('tcp'), printerRef: z.string().optional(),
    }).parse(req.body);
    let password = body.password;
    if (!password && body.printerRef) {
      const e = ctx.get(body.printerRef);
      if (e?.doc.mqttPasswordEnc) password = PrinterManager.fromDoc(e.doc).password;
    }
    if (!password) throw new HttpError(400, 'Password is required');
    const printerId = await PrinterManager.discover({ ip: body.ip, username: body.mqttUsername, password, transport: body.transport });
    res.json({ ok: true, printerId });
  }));

  return r;
}
