import http from 'node:http';
import { verifyScoped } from '../auth/tokens.js';
import { HttpError } from '../util/errors.js';

function cameraTarget(printer) {
  if (!printer?.ip || printer.cameraEnabled === false) throw new HttpError(404, 'Camera not available');
  return { host: printer.ip, port: printer.cameraPort || 8080 };
}

/** Accepts ?token=<short-lived camera token> because <img> cannot send headers. */
export function cameraAuth(req, _res, next) {
  try {
    verifyScoped(String(req.query.token || ''), 'camera');
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired camera token'));
  }
}

function pipeCamera(req, res, next, printer, query, contentTypeFallback) {
  let target;
  try { target = cameraTarget(printer); } catch (e) { return next(e); }
  const upstream = http.get({ host: target.host, port: target.port, path: `/?action=${query}`, timeout: 8000 }, (up) => {
    if (up.statusCode !== 200) { up.resume(); return next(new HttpError(502, `Camera returned ${up.statusCode}`)); }
    res.writeHead(200, {
      'Content-Type': up.headers['content-type'] || contentTypeFallback,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
    });
    up.pipe(res);
    up.on('error', () => res.end());
  });
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', (e) => { if (!res.headersSent) next(new HttpError(502, `Camera unreachable: ${e.message}`)); else res.end(); });
  req.on('close', () => upstream.destroy());
}

export const streamHandler = (getPrinter) => (req, res, next) => pipeCamera(req, res, next, getPrinter(), 'stream', 'multipart/x-mixed-replace');
export const snapshotHandler = (getPrinter) => (req, res, next) => pipeCamera(req, res, next, getPrinter(), 'snapshot', 'image/jpeg');
