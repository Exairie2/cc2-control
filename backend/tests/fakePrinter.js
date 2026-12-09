import net from 'node:net';
import Aedes from 'aedes';

/** Minimal fake CC2 broker for tests: speaks the register / api_request / api_response protocol. */
export async function startFakePrinter({ printerId = 'PRN123', password = 'secret', port = 0 } = {}) {
  const aedes = typeof Aedes.createBroker === 'function' ? Aedes.createBroker() : new Aedes();
  aedes.authenticate = (_c, user, pass, cb) => cb(null, user === 'elegoo' && pass?.toString() === password);
  const server = net.createServer(aedes.handle);
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const calls = [];
  const state = {
    machine_status: { status: 0, sub_status: 0, progress: 0, exception_status: [] },
    print_status: { filename: '', state: '', uuid: '' },
    extruder: { temperature: 24, target: 0 },
    heater_bed: { temperature: 23, target: 0 },
    fans: { fan: { speed: 0 } },
    led: { status: 1 },
  };
  const failMethods = new Set();

  aedes.on('publish', (packet, client) => {
    if (!client) return;
    const topic = packet.topic;
    let msg;
    try { msg = JSON.parse(packet.payload.toString()); } catch { return; }
    if (topic === `elegoo/${printerId}/api_register`) {
      aedes.publish({ topic: `elegoo/${printerId}/${msg.client_id}_req/register_response`, payload: JSON.stringify({ client_id: msg.client_id, error: 'ok' }) }, () => {});
      return;
    }
    const m = topic.match(/^elegoo\/[^/]+\/([^/]+)\/api_request$/);
    if (m && msg.method) {
      calls.push(msg);
      const reply = (result) => aedes.publish({ topic: `elegoo/${printerId}/${m[1]}/api_response`, payload: JSON.stringify({ id: msg.id, method: msg.method, result }) }, () => {});
      if (failMethods.has(msg.method)) return reply({ error_code: 1003 });
      switch (msg.method) {
        case 1001: return reply({ error_code: 0, machine_model: 'CC2', sn: 'SN1', hostname: 'cc2', ip: '127.0.0.1' });
        case 1002: return reply({ error_code: 0, ...JSON.parse(JSON.stringify(state)) });
        case 1044: return reply({ error_code: 0, file_list: [{ file_name: 'cube.gcode', size: 1234 }] });
        case 1045: return reply({ error_code: 0, thumbnail: 'AAAA' });
        case 2005: return reply({ error_code: 0, canvas_info: { canvas_list: [] } });
        default: return reply({ error_code: 0 });
      }
    }
  });

  const push = (delta) => aedes.publish({ topic: `elegoo/${printerId}/api_status`, payload: JSON.stringify({ method: 6000, result: delta }) }, () => {});
  // announce status so discovery can learn the id
  const announce = setInterval(() => push({}), 200);

  return {
    port: server.address().port, printerId, password, calls, push, failMethods, state,
    stop: () => new Promise((r) => { clearInterval(announce); aedes.close(() => server.close(r)); }),
  };
}
