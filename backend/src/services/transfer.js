import { PrinterManager } from '../printer/manager.js';
import { uploadToPrinter } from '../printer/upload.js';
import { HttpError } from '../util/errors.js';

/** One upload pipeline shared by the web UI and the slicer (OctoPrint-compatible) endpoint. */
export async function sendToPrinter(ctx, { filePath, filename, print = false, allowPrint = false }) {
  const m = ctx.manager;
  if (!ctx.printer?.ip) throw new HttpError(409, 'Printer is not configured');
  if (!m.state.connected) throw new HttpError(503, 'Printer is offline', 'NOT_CONNECTED');
  if (print && !allowPrint) throw new HttpError(403, 'This API key may not start prints');
  if (print && m.state.printState !== 'idle') throw new HttpError(409, 'Printer is busy, file not started');

  const { password } = PrinterManager.fromDoc(ctx.printer);
  const result = await uploadToPrinter({ ip: ctx.printer.ip, token: password, filePath, filename, port: ctx.uploadPort });
  m.state.addEvent('upload', `Uploaded ${filename} (${(result.bytes / 1048576).toFixed(1)} MB)`);

  let started = false;
  if (print) {
    const d = ctx.printer.printDefaults?.toObject?.() ?? {};
    await m.startPrint({ ...d, filename });
    started = true;
  }
  return { ...result, started };
}
