import { create } from 'zustand';
import { api, getAccessToken } from './api';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type PrinterSnapshot = {
  connected: boolean;
  normalized: string;
  phase: { label: string; variant: string };
  printState: 'idle' | 'printing' | 'paused';
  machine?: { status: number; sub_status: number; progress: number; exception_status?: any[] };
  print?: { filename?: string; state?: string; current_layer?: number; remaining_time_sec?: number; print_duration?: number; total_duration?: number };
  extruder?: { temperature: number; target: number };
  bed?: { temperature: number; target: number };
  fans?: Record<string, { speed: number } | undefined>;
  led?: { status: number };
  position?: { x?: number; y?: number; z?: number; speed_mode?: number; speed?: number };
  toolhead?: { homed_axes?: string };
  chamber?: { temperature?: number };
  canvas?: any;
  thumbnail?: string | null;
  deviceInfo?: any;
};
export type PrinterEvent = { ts: string; kind: string; message: string };
export type TempPoint = { t: number; nozzle: number; bed: number };

type PrinterStore = {
  link: 'connecting' | 'open' | 'closed';
  state: PrinterSnapshot | null;
  events: PrinterEvent[];
  temps: TempPoint[];
  set: (p: Partial<PrinterStore>) => void;
};

export const usePrinter = create<PrinterStore>((set) => ({
  link: 'closed', state: null, events: [], temps: [], set: (p) => set(p),
}));

let ws: WebSocket | null = null;
let stopped = true;
let retry = 1;
let timer: number | undefined;

async function open() {
  if (stopped || !getAccessToken()) return;
  usePrinter.getState().set({ link: 'connecting' });
  try {
    const { data } = await api.post<{ ticket: string }>('/auth/ws-ticket');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?ticket=${encodeURIComponent(data.ticket)}`);
  } catch {
    return schedule();
  }
  ws.onopen = () => { retry = 1; usePrinter.getState().set({ link: 'open' }); };
  ws.onmessage = (m) => {
    let msg: any;
    try { msg = JSON.parse(m.data); } catch { return; }
    const st = usePrinter.getState();
    if (msg.type === 'state') {
      const s = msg.data as PrinterSnapshot;
      const last = st.temps[st.temps.length - 1];
      const now = Date.now();
      const temps = !last || now - last.t >= 3000
        ? [...st.temps, { t: now, nozzle: s.extruder?.temperature ?? 0, bed: s.bed?.temperature ?? 0 }].slice(-300)
        : st.temps;
      st.set({ state: s, temps });
    } else if (msg.type === 'event') {
      st.set({ events: [...st.events, msg.data].slice(-100) });
    } else if (msg.type === 'history') {
      st.set({ events: msg.data.events ?? [], temps: msg.data.temps ?? [] });
    }
  };
  ws.onclose = () => { usePrinter.getState().set({ link: 'closed' }); ws = null; schedule(); };
  ws.onerror = () => ws?.close();
}

function schedule() {
  if (stopped) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(open, Math.min(retry++ * 1500, 15000));
}

export function connectRealtime() {
  stopped = false;
  if (!ws) open();
}
export function disconnectRealtime() {
  stopped = true;
  window.clearTimeout(timer);
  ws?.close();
  ws = null;
  usePrinter.getState().set({ link: 'closed', state: null, events: [], temps: [] });
}
