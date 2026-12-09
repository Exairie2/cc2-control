import { WebSocketServer } from 'ws';
import { verifyScoped } from '../auth/tokens.js';
import { logger } from '../util/log.js';

const log = logger('ws');

/** Authenticated realtime channel. Client connects with ?ticket=<30s ws ticket>. */
export function attachWs(server, registry) {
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
  const broadcast = (msg) => {
    const m = JSON.stringify(msg);
    for (const c of clients) if (c.readyState === 1) c.send(m);
  };
  const stateMsg = (e) => ({ type: 'state', printerId: e.id, data: e.driver.state.snapshot() });
  const histMsg = (e) => ({ type: 'history', printerId: e.id, data: { events: e.driver.state.events.slice(-30), temps: e.driver.state.tempHistory } });
  const listMsg = () => ({ type: 'printers', data: registry.publicList() });

  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
    ws.on('message', (raw) => {
      try { if (JSON.parse(raw).type === 'ping') send(ws, { type: 'pong' }); } catch { /* ignore */ }
    });
    send(ws, listMsg());
    for (const e of registry.list()) { send(ws, stateMsg(e)); send(ws, histMsg(e)); }
  });

  // coalesce state pushes per printer: at most ~4 per second each
  const timers = new Map();
  registry.on('change', (id) => {
    if (timers.has(id) || clients.size === 0) return;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      const e = registry.get(id);
      if (e) broadcast(stateMsg(e));
    }, 250));
  });
  registry.on('event', (id, ev) => broadcast({ type: 'event', printerId: id, data: ev }));
  registry.on('terminal', (id, t) => broadcast({ type: 'terminal', printerId: id, data: t }));
  registry.on('list', () => {
    broadcast(listMsg());
    for (const e of registry.list()) broadcast(stateMsg(e)), broadcast(histMsg(e));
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
