import { env } from '../config/env.js';
const levels = { debug: 10, info: 20, warn: 30, error: 40 };
const min = levels[env.logLevel] ?? 20;
const fmt = (lvl, scope, args) => console[lvl === 'debug' ? 'log' : lvl](`${new Date().toISOString()} ${lvl.toUpperCase()} [${scope}]`, ...args);
export function logger(scope) {
  const mk = (lvl) => (...args) => levels[lvl] >= min && fmt(lvl, scope, args);
  return { debug: mk('debug'), info: mk('info'), warn: mk('warn'), error: mk('error') };
}
