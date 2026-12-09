import { create } from 'zustand';

type Toast = { id: number; kind: 'ok' | 'error' | 'info'; text: string };
type Store = { toasts: Toast[]; push: (kind: Toast['kind'], text: string) => void; dismiss: (id: number) => void };
let n = 0;
export const useToasts = create<Store>((set) => ({
  toasts: [],
  push(kind, text) {
    const id = ++n;
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 3500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
export const toast = {
  ok: (t: string) => useToasts.getState().push('ok', t),
  error: (t: string) => useToasts.getState().push('error', t),
  info: (t: string) => useToasts.getState().push('info', t),
};
