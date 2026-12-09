import { create } from 'zustand';
import { api, refreshSession, setAccessToken, setSessionLostHandler, User } from './api';

type AuthState = {
  ready: boolean;
  user: User | null;
  setupRequired: boolean;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  setup: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

export const useAuth = create<AuthState>((set) => ({
  ready: false,
  user: null,
  setupRequired: false,
  async bootstrap() {
    const { data } = await api.get<{ setupRequired: boolean }>('/auth/status');
    if (data.setupRequired) return set({ ready: true, setupRequired: true, user: null });
    const s = await refreshSession();
    set({ ready: true, setupRequired: false, user: s?.user ?? null });
  },
  async login(username, password) {
    const { data } = await api.post('/auth/login', { username, password });
    setAccessToken(data.accessToken);
    set({ user: data.user });
  },
  async setup(username, password) {
    const { data } = await api.post('/auth/setup', { username, password });
    setAccessToken(data.accessToken);
    set({ user: data.user, setupRequired: false });
  },
  async logout() {
    await api.post('/auth/logout').catch(() => {});
    setAccessToken(null);
    set({ user: null });
  },
}));

setSessionLostHandler(() => { setAccessToken(null); useAuth.setState({ user: null }); });

export const can = (user: User | null, min: 'viewer' | 'operator' | 'admin') => {
  const rank = { viewer: 1, operator: 2, admin: 3 } as const;
  return !!user && rank[user.role] >= rank[min];
};
