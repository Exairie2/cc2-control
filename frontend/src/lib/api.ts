import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';

export type User = { id: string; username: string; role: 'admin' | 'operator' | 'viewer' };

// Access token lives in memory only; the refresh token is an httpOnly cookie.
let accessToken: string | null = null;
export const setAccessToken = (t: string | null) => { accessToken = t; };
export const getAccessToken = () => accessToken;

export const api = axios.create({ baseURL: '/api/v1', withCredentials: true, timeout: 30000 });

// Which printer API calls apply to (the printer switcher sets this).
let printerId: string | null = null;
export const setPrinterHeader = (id: string | null) => { printerId = id; };

api.interceptors.request.use((cfg: InternalAxiosRequestConfig) => {
  if (accessToken) cfg.headers.Authorization = `Bearer ${accessToken}`;
  if (printerId && !cfg.url?.startsWith('/auth/') && !cfg.url?.startsWith('/printers') && !cfg.url?.startsWith('/users') && !cfg.url?.startsWith('/apikeys')) cfg.headers['X-Printer-Id'] = printerId;
  return cfg;
});

type Session = { accessToken: string; user: User };
let refreshing: Promise<Session | null> | null = null;
let onSessionLost: (() => void) | null = null;
export const setSessionLostHandler = (fn: () => void) => { onSessionLost = fn; };

export function refreshSession(): Promise<Session | null> {
  if (!refreshing) {
    refreshing = axios.post<Session>('/api/v1/auth/refresh', {}, { withCredentials: true })
      .then((r) => { setAccessToken(r.data.accessToken); return r.data; })
      .catch(() => { setAccessToken(null); return null; })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

api.interceptors.response.use(undefined, async (err: AxiosError) => {
  const cfg = err.config as (InternalAxiosRequestConfig & { _retried?: boolean }) | undefined;
  const isAuthCall = cfg?.url?.startsWith('/auth/');
  if (err.response?.status === 401 && cfg && !cfg._retried && !isAuthCall) {
    cfg._retried = true;
    const s = await refreshSession();
    if (s) return api(cfg);
    onSessionLost?.();
  }
  return Promise.reject(err);
});

export function errorMessage(e: unknown): string {
  const ax = e as AxiosError<{ error?: string; details?: string[] }>;
  const d = ax.response?.data;
  if (d?.details?.length) return `${d.error}: ${d.details.join('; ')}`;
  return d?.error || ax.message || 'Something went wrong';
}
