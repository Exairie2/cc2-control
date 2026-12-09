import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { ZodError } from 'zod';
import authRoutes from './auth/routes.js';
import { authenticate, requireRole } from './auth/middleware.js';
import { cameraAuth, snapshotHandler, streamHandler } from './camera/proxy.js';
import { env } from './config/env.js';
import apiKeyRoutes from './routes/apikeys.js';
import fileRoutes from './routes/files.js';
import historyRoutes from './routes/history.js';
import printerRoutes from './routes/printer.js';
import printersRoutes from './routes/printers.js';
import slicerRoutes from './routes/slicer.js';
import systemRoutes from './routes/system.js';
import userRoutes from './routes/users.js';
import { logger } from './util/log.js';

const log = logger('http');

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  if (env.trustProxy) app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  if (env.corsOrigin) {
    app.use((req, res, next) => {
      if (req.headers.origin === env.corsOrigin) {
        res.setHeader('Access-Control-Allow-Origin', env.corsOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Api-Key, X-Printer-Id');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }
  app.use(cookieParser());

  // Slicer compatibility routes (multipart; must be before the JSON parser is irrelevant, multer handles bodies)
  app.use('/api', slicerRoutes(ctx));

  app.use(express.json({ limit: '256kb' }));

  const v1 = express.Router();
  v1.use('/auth', authRoutes);
  v1.get('/camera/stream', cameraAuth, streamHandler((req) => { try { return ctx.resolve(req).doc; } catch { return null; } }));
  v1.get('/camera/snapshot', cameraAuth, snapshotHandler((req) => { try { return ctx.resolve(req).doc; } catch { return null; } }));
  v1.use(systemRoutes(ctx));
  v1.use(printersRoutes(ctx));
  v1.use(printerRoutes(ctx));
  v1.use(fileRoutes(ctx));
  v1.use(historyRoutes(ctx));
  v1.use(userRoutes());
  v1.use(apiKeyRoutes(ctx));
  v1.use((_req, _res, next) => next(Object.assign(new Error('Not found'), { status: 404 })));
  app.use('/api/v1', v1);

  // Frontend (built SPA)
  if (fs.existsSync(path.join(env.frontendDir, 'index.html'))) {
    app.use(express.static(env.frontendDir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => res.sendFile(path.join(env.frontendDir, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    }
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large' });
    const status = err.status || 500;
    if (status >= 500) log.error(req.method, req.originalUrl, err);
    res.status(status).json({ error: status >= 500 && !err.status ? 'Internal error' : err.message, code: err.code });
  });

  return app;
}

export { authenticate, requireRole };
