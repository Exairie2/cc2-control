import { create } from 'zustand';
import { api, getAccessToken, setPrinterHeader } from './api';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Caps = {
  led?: boolean; speedMode?: boolean; canvas?: boolean; thumbnails?: boolean; terminal?: boolean; deleteFiles?: boolean;
  emergencyStop?: boolean; fans?: string[]; temperatureWhilePrinting?: boolean; uploadExts?: string[];
};
export type PrinterInfo = {
  id: string; kind: 'cc2' | 'marlin'; name: string; connected: boolean; running?: boolean; caps: Caps;
  cameraEnabled?: boolean; cameraPort?: number; cameraUrl?: string;
  // cc2
  ip?: string; printerId?: string; mqttUsername?: string; transport?: string; hasPassword?: boolean; printDefaults?: any;
  // marlin
  serialPort?: string; baudRate?: number; cancelGcode?: string; pauseGcode?: string; resumeGcode?: string;
};
export type PrinterSnapshot = {
  kind?: 'cc2' | 'marlin';
  caps?: Caps;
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
export type TermLine = { ts: string; dir: 'tx' | 'rx'; text: string };

type Slot = { state: PrinterSnapshot | null; events: PrinterEvent[]; temps: TempPoint[]; terminal: TermLine[] };
const emptySlot = (): Slot => ({ state: null, events: [], temps: [], terminal: [] });

type PrinterStore = {
  link: 'connecting' | 'open' | 'closed';
  printers: PrinterInfo[];
  selectedId: string | null;
  byId: Record<string, Slot>;
  // view of the selected printer (kept as top-level fields so components stay simple)
  state: PrinterSnapshot | null;
  events: PrinterEvent[];
  temps: TempPoint[];
  terminal: TermLine[];
  select: (id: string) => void;
  set: (p: Partial<PrinterStore>) => void;
};

const SEL_KEY = 'cc2-printer';
const readSel = () => { try { return localStorage.getItem(SEL_KEY); } catch { return null; } };

function view(st: Pick<PrinterStore, 'byId' | 'selectedId'>) {
  const s = (st.selectedId && st.byId[st.selectedId]) || emptySlot();
  return { state: s.state, events: s.events, temps: s.temps, terminal: s.terminal };
}

export const usePrinter = create<PrinterStore>((set, get) => ({
  link: 'closed', printers: [], selectedId: null, byId: {}, state: null, events: [], temps: [], terminal: [],
  select: (id) => {
    try { localStorage.setItem(SEL_KEY, id); } catch { /* ignore */ }
    setPrinterHeader(id);
    set({ selectedId: id, ...view({ byId: get().byId, selectedId: id }) });
  },
  set: (p) => set(p),
}));

/** Selected printer's capabilities (empty until known). */
const NO_CAPS: Caps = {};
export const useCaps = (): Caps => usePrinter((s) => s.state?.caps ?? s.printers.find((p) => p.id === s.selectedId)?.caps ?? NO_CAPS);
export const useSelectedInfo = () => usePrinter((s) => s.printers.find((p) => p.id === s.selectedId) ?? null);

function patchSlot(id: string, fn: (s: Slot) => Slot) {
  const st = usePrinter.getState();
  const byId = { ...st.byId, [id]: fn(st.byId[id] ?? emptySlot()) };
  usePrinter.setState({ byId, ...(id === st.selectedId ? view({ byId, selectedId: id }) : {}) });
}

function applyList(list: PrinterInfo[]) {
  const st = usePrinter.getState();
  const byId: Record<string, Slot> = {};
  for (const p of list) byId[p.id] = st.byId[p.id] ?? emptySlot();
  let sel = st.selectedId && byId[st.selectedId] ? st.selectedId : null;
  if (!sel) { const saved = readSel(); sel = (saved && byId[saved] ? saved : list[0]?.id) ?? null; }
  setPrinterHeader(sel);
  usePrinter.setState({ printers: list, byId, selectedId: sel, ...view({ byId, selectedId: sel }) });
}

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
    const id: string | undefined = msg.printerId;
    if (msg.type === 'printers') return applyList(msg.data as PrinterInfo[]);
    if (!id) return;
    if (msg.type === 'state') {
      const s = msg.data as PrinterSnapshot;
      patchSlot(id, (slot) => {
        const last = slot.temps[slot.temps.length - 1];
        const now = Date.now();
        const temps = !last || now - last.t >= 3000
          ? [...slot.temps, { t: now, nozzle: s.extruder?.temperature ?? 0, bed: s.bed?.temperature ?? 0 }].slice(-300)
          : slot.temps;
        return { ...slot, state: s, temps };
      });
    } else if (msg.type === 'event') {
      patchSlot(id, (slot) => ({ ...slot, events: [...slot.events, msg.data].slice(-100) }));
    } else if (msg.type === 'terminal') {
      patchSlot(id, (slot) => ({ ...slot, terminal: [...slot.terminal, msg.data].slice(-500) }));
    } else if (msg.type === 'history') {
      patchSlot(id, (slot) => ({ ...slot, events: msg.data.events ?? [], temps: msg.data.temps ?? [] }));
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
  setPrinterHeader(null);
  usePrinter.setState({ link: 'closed', printers: [], selectedId: null, byId: {}, state: null, events: [], temps: [], terminal: [] });
}
