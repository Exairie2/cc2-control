import { HttpError } from '../util/errors.js';

/**
 * One upload pipeline shared by the web UI and the slicer (OctoPrint-compatible) endpoint.
 * `entry` is a registry entry ({ driver, doc, printDefaults() }).
 */
export async function sendToPrinter(entry, { filePath, filename, print = false, allowPrint = false }) {
  const d = entry.driver;
  if (!d.state.connected) throw new HttpError(503, 'Printer is offline', 'NOT_CONNECTED');
  if (print && !allowPrint) throw new HttpError(403, 'This API key may not start prints');
  if (print && d.state.printState !== 'idle') throw new HttpError(409, 'Printer is busy, file not started');

  const result = await d.receiveFile({ filePath, filename });
  d.state.addEvent('upload', `Uploaded ${filename} (${(result.bytes / 1048576).toFixed(1)} MB)`);

  let started = false;
  if (print) {
    await d.startPrint(entry.doc.kind === 'marlin' ? { filename } : { ...entry.printDefaults(), filename });
    started = true;
  }
  return { ...result, started };
}
