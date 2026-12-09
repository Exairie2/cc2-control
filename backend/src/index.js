import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { attachWs } from './realtime/wsServer.js';
import { AppContext } from './services/context.js';
import { attachRecorder } from './services/recorder.js';
import { logger } from './util/log.js';

const log = logger('main');

export async function start({ mongoUri = env.mongoUri, port = env.port } = {}) {
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 });
  log.info('MongoDB connected');
  const ctx = new AppContext();
  await ctx.load();
  attachRecorder(ctx);
  const app = createApp(ctx);
  const server = http.createServer(app);
  attachWs(server, ctx.manager);
  await new Promise((r) => server.listen(port, r));
  log.info(`listening on :${port}`);
  await ctx.startLink();
  const shutdown = async () => {
    log.info('shutting down');
    await ctx.manager.stop().catch(() => {});
    server.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return { ctx, server, app };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('index.js')) {
  start().catch((e) => { console.error('fatal:', e); process.exit(1); });
}
