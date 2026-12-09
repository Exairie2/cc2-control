import { WebSocketServer } from 'ws';
import { verifyScoped } from '../auth/tokens.js';
import { logger } from '../util/log.js';

const log = logger('ws');

/** Authenticated realtime channel. Client connects with ?ticket=<30s ws ticket>. */
export function attachWs(server, manager) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const clients = new Set();

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    let user;
    try {
      user = verifyScoped(url.searchParams.get('ticket') || '', 'ws');
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.user = user;
      wss.emit('connection', ws, req);
    });
  });

  const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
  const stateMsg = () => ({ type: 'state', data: manager.state.snapshot() });

  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
    ws.on('message', (raw) => {
      try { if (JSON.parse(raw).type === 'ping') send(ws, { type: 'pong' }); } catch { /* ignore */ }
    });
    send(ws, stateMsg());
    send(ws, { type: 'history', data: { events: manager.state.events.slice(-30), temps: manager.state.tempHistory } });
  });

  // coalesce state pushes: at most ~4 per second
  let timer = null;
  manager.state.on('change', () => {
    if (timer || clients.size === 0) return;
    timer = setTimeout(() => {
      timer = null;
      const m = JSON.stringify(stateMsg());
      for (const c of clients) if (c.readyState === 1) c.send(m);
    }, 250);
  });
  manager.on('event', (e) => {
    const m = JSON.stringify({ type: 'event', data: e });
    for (const c of clients) if (c.readyState === 1) c.send(m);
  });

  const hb = setInterval(() => {
    for (const c of clients) {
      if (!c.isAlive) { c.terminate(); continue; }
      c.isAlive = false;
      c.ping();
    }
  }, 30_000);
  wss.on('close', () => clearInterval(hb));
  log.info('realtime channel ready at /ws');
  return wss;
}
