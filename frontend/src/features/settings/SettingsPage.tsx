import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Palette, Plug, Trash2, UserCog, Users } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { can, useAuth } from '../../lib/auth';
import { fmtDate, fromNow } from '../../lib/format';
import { toast } from '../../lib/toast';
import { useAction } from '../../lib/useAction';
import { Confirm, Empty, Field, Modal, Panel } from '../../components/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'printer' | 'slicer' | 'users' | 'account' | 'appearance';

export default function SettingsPage() {
  const user = useAuth((s) => s.user);
  const [tab, setTab] = useState<Tab>(can(user, 'admin') ? 'printer' : can(user, 'operator') ? 'slicer' : 'account');
  const tabs: { id: Tab; label: string; icon: any; show: boolean }[] = [
    { id: 'printer', label: 'Printer', icon: Plug, show: can(user, 'admin') },
    { id: 'slicer', label: 'Slicer access', icon: KeyRound, show: can(user, 'operator') },
    { id: 'users', label: 'Users', icon: Users, show: can(user, 'admin') },
    { id: 'account', label: 'Account', icon: UserCog, show: true },
    { id: 'appearance', label: 'Appearance', icon: Palette, show: true },
  ];
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap gap-1 rounded-lg bg-panel p-1 ring-1 ring-line/60">
        {tabs.filter((t) => t.show).map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)} className={`btn ${tab === id ? 'btn-primary' : 'btn-ghost'}`}><Icon size={16} />{label}</button>
        ))}
      </div>
      {tab === 'printer' && <PrinterTab />}
      {tab === 'slicer' && <SlicerTab />}
      {tab === 'users' && <UsersTab />}
      {tab === 'account' && <AccountTab />}
      {tab === 'appearance' && <AppearanceTab />}
    </div>
  );
}

function PrinterTab() {
  const { busy, run } = useAction();
  const [loaded, setLoaded] = useState(false);
  const [f, setF] = useState({ name: 'Elegoo CC2', ip: '', mqttUsername: 'elegoo', password: '', transport: 'tcp', cameraEnabled: true, cameraPort: 8080, plate: 'textured', timelapse: false, bedlevelForce: true });
  const [hasPassword, setHasPassword] = useState(false);
  const [printerId, setPrinterId] = useState('');
  useEffect(() => {
    api.get('/printer').then((r) => {
      const p = r.data.printer;
      if (p) {
        setF((x) => ({ ...x, name: p.name, ip: p.ip, mqttUsername: p.mqttUsername, transport: p.transport, cameraEnabled: p.cameraEnabled, cameraPort: p.cameraPort, plate: p.printDefaults?.plate ?? 'textured', timelapse: !!p.printDefaults?.timelapse, bedlevelForce: p.printDefaults?.bedlevelForce ?? true }));
        setHasPassword(p.hasPassword); setPrinterId(p.printerId);
      }
      setLoaded(true);
    });
  }, []);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));

  async function save(e: FormEvent) {
    e.preventDefault();
    const body: any = { name: f.name, ip: f.ip, mqttUsername: f.mqttUsername, transport: f.transport, cameraEnabled: f.cameraEnabled, cameraPort: Number(f.cameraPort),
      printDefaults: { plate: f.plate, timelapse: f.timelapse, bedlevelForce: f.bedlevelForce } };
    if (f.password) body.password = f.password;
    const r = await run(() => api.put('/printer', body), 'Saved. Reconnecting to the printer…');
    if (r) { setHasPassword(r.data.printer.hasPassword); set('password', ''); setPrinterId(r.data.printer.printerId); }
  }
  async function test() {
    const r = await run(() => api.post('/printer/test', { ip: f.ip, mqttUsername: f.mqttUsername, transport: f.transport, password: f.password || undefined }));
    if (r) toast.ok(`Printer reachable. Printer ID: ${r.data.printerId}`);
  }
  if (!loaded) return <Empty>Loading…</Empty>;
  return (
    <Panel title="Printer connection" icon={<Plug size={18} />} collapsible={false}>
      <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field label="Display name"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Printer IP / host"><input className="input" value={f.ip} onChange={(e) => set('ip', e.target.value)} placeholder="192.168.1.50" required /></Field>
        <Field label="MQTT username"><input className="input" value={f.mqttUsername} onChange={(e) => set('mqttUsername', e.target.value)} /></Field>
        <Field label="Access password" hint={hasPassword ? 'A password is saved. Leave blank to keep it.' : 'The LAN-mode password shown on the printer.'}>
          <input className="input" type="password" value={f.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" required={!hasPassword} />
        </Field>
        <Field label="Transport" hint="TCP (port 1883) is the default. Try WebSocket (9001) if TCP fails.">
          <select className="input" value={f.transport} onChange={(e) => set('transport', e.target.value)}><option value="tcp">MQTT over TCP (1883)</option><option value="ws">MQTT over WebSocket (9001)</option></select>
        </Field>
        <Field label="Printer ID" hint="Discovered automatically."><input className="input" value={printerId || '(not discovered yet)'} readOnly /></Field>
        <Field label="Camera port"><input className="input" type="number" value={f.cameraPort} onChange={(e) => set('cameraPort', e.target.value)} min={1} max={65535} /></Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={f.cameraEnabled} onChange={(e) => set('cameraEnabled', e.target.checked)} />Camera enabled</label>
        <div className="sm:col-span-2"><h3 className="mb-2 text-sm font-semibold">Print defaults (used by slicer uploads)</h3></div>
        <Field label="Build plate"><select className="input" value={f.plate} onChange={(e) => set('plate', e.target.value)}><option value="textured">Textured</option><option value="smooth">Smooth</option></select></Field>
        <div className="flex flex-col justify-end gap-2 pb-1 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.bedlevelForce} onChange={(e) => set('bedlevelForce', e.target.checked)} />Force bed levelling</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.timelapse} onChange={(e) => set('timelapse', e.target.checked)} />Timelapse</label>
        </div>
        <div className="flex gap-2 sm:col-span-2">
          <button className="btn btn-primary" disabled={busy}>Save & connect</button>
          <button type="button" className="btn" disabled={busy || !f.ip || (!f.password && !hasPassword)} onClick={test}>Test connection</button>
        </div>
      </form>
    </Panel>
  );
}

function SlicerTab() {
  const [keys, setKeys] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const { run } = useAction();
  const load = useCallback(() => api.get('/apikeys').then((r) => setKeys(r.data.keys)).catch(() => setKeys([])), []);
  useEffect(() => { load(); }, [load]);
  const origin = location.origin;
  return (
    <div className="space-y-4">
      <Panel title="OrcaSlicer setup" icon={<KeyRound size={18} />} collapsible={false}>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-mute">
          <li>Create an API key below and copy it (it is shown only once).</li>
          <li>In OrcaSlicer: <em>Printer settings → Connectivity → Physical printer</em> (the icon next to the printer name).</li>
          <li>Host type: <b className="text-ink">OctoPrint</b>. Hostname: <code className="rounded bg-raised px-1 text-ink">{origin}</code></li>
          <li>Paste the API key into the <em>API Key</em> field and press <em>Test</em>.</li>
          <li>Use <b className="text-ink">Upload</b> or <b className="text-ink">Upload and Print</b> from the slice preview.</li>
        </ol>
        <p className="mt-3 text-xs text-warn">Keys travel in clear text over plain HTTP. That is fine on your home network; use HTTPS (reverse proxy / VPN) for anything remote.</p>
      </Panel>
      <Panel title="API keys" icon={<KeyRound size={18} />} collapsible={false} actions={<button className="btn btn-primary" onClick={() => setCreating(true)}>New key</button>}>
        {!keys ? <Empty>Loading…</Empty> : keys.length === 0 ? <Empty>No keys yet.</Empty> : (
          <ul className="divide-y divide-line/60">
            {keys.map((k) => (
              <li key={k.id} className="flex items-center gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{k.name} <span className="ml-1 rounded bg-raised px-1.5 py-0.5 text-xs text-mute">{k.scope}</span></p>
                  <p className="text-xs text-mute">cc2_{k.prefix}… · created {fromNow(k.createdAt)} · {k.lastUsedAt ? `last used ${fromNow(k.lastUsedAt)} from ${k.lastUsedIp}` : 'never used'}</p>
                </div>
                <button className="btn btn-ghost text-bad" onClick={() => setRevoke(k)} aria-label={`Revoke ${k.name}`}><Trash2 size={16} /></button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {creating && <NewKeyDialog onClose={() => setCreating(false)} onCreated={(k) => { setCreating(false); setCreated(k); load(); }} />}
      {created && (
        <Modal title="Copy your API key" onClose={() => setCreated(null)}>
          <div className="space-y-3">
            <p className="text-sm text-mute">This is the only time the full key is shown.</p>
            <div className="flex gap-2"><input className="input font-mono text-xs" readOnly value={created} onFocus={(e) => e.target.select()} />
              <button className="btn" onClick={() => { navigator.clipboard?.writeText(created); toast.ok('Copied'); }}><Copy size={16} /></button></div>
            <div className="flex justify-end"><button className="btn btn-primary" onClick={() => setCreated(null)}>Done</button></div>
          </div>
        </Modal>
      )}
      {revoke && <Confirm danger title="Revoke key?" confirmLabel="Revoke" message={<>Slicers using <b>{revoke.name}</b> will stop working.</>} onCancel={() => setRevoke(null)}
        onConfirm={async () => { const k = revoke; setRevoke(null); await run(() => api.delete(`/apikeys/${k.id}`), 'Key revoked'); load(); }} />}
    </div>
  );
}

function NewKeyDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => void }) {
  const [name, setName] = useState('OrcaSlicer');
  const [scope, setScope] = useState('upload');
  const { busy, run } = useAction();
  return (
    <Modal title="New API key" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => api.post('/apikeys', { name, scope })); if (r) onCreated(r.data.key); }}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></Field>
        <Field label="Permissions" hint="Upload-only keys cannot start prints, even if the slicer asks to.">
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}><option value="upload">Upload only</option><option value="upload+print">Upload and start print</option></select>
        </Field>
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>Create key</button></div>
      </form>
    </Modal>
  );
}

function UsersTab() {
  const me = useAuth((s) => s.user);
  const [users, setUsers] = useState<any[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState<any>(null);
  const [reset, setReset] = useState<any>(null);
  const { run } = useAction();
  const load = useCallback(() => api.get('/users').then((r) => setUsers(r.data.users)), []);
  useEffect(() => { load(); }, [load]);
  const patch = async (u: any, body: any, ok: string) => { await run(() => api.patch(`/users/${u.id}`, body), ok); load(); };
  return (
    <Panel title="Users" icon={<Users size={18} />} collapsible={false} actions={<button className="btn btn-primary" onClick={() => setAdding(true)}>Add user</button>}>
      {!users ? <Empty>Loading…</Empty> : (
        <ul className="divide-y divide-line/60">
          {users.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <div className="min-w-0 flex-1"><p className="font-medium">{u.username}{u.id === me?.id && <span className="ml-2 text-xs text-mute">(you)</span>}{u.disabled && <span className="ml-2 rounded bg-bad/20 px-1.5 text-xs text-bad">disabled</span>}</p>
                <p className="text-xs text-mute">Last sign-in: {u.lastLoginAt ? fmtDate(u.lastLoginAt) : 'never'}</p></div>
              <select className="input !w-auto !py-1" value={u.role} onChange={(e) => patch(u, { role: e.target.value }, 'Role updated')} aria-label={`Role for ${u.username}`}>
                <option value="viewer">Viewer</option><option value="operator">Operator</option><option value="admin">Admin</option>
              </select>
              <button className="btn" onClick={() => setReset(u)}>Reset password</button>
              <button className="btn" onClick={() => patch(u, { disabled: !u.disabled }, u.disabled ? 'Enabled' : 'Disabled')}>{u.disabled ? 'Enable' : 'Disable'}</button>
              {u.id !== me?.id && <button className="btn btn-ghost text-bad" onClick={() => setDel(u)} aria-label={`Delete ${u.username}`}><Trash2 size={16} /></button>}
            </li>
          ))}
        </ul>
      )}
      {adding && <AddUser onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(); }} />}
      {reset && <ResetPw user={reset} onClose={() => setReset(null)} />}
      {del && <Confirm danger title="Delete user?" confirmLabel="Delete" message={<>Delete <b>{del.username}</b>? Their API keys and sessions are revoked.</>} onCancel={() => setDel(null)}
        onConfirm={async () => { const u = del; setDel(null); await run(() => api.delete(`/users/${u.id}`), 'User deleted'); load(); }} />}
    </Panel>
  );
}

function AddUser({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ username: '', password: '', role: 'viewer' });
  const { busy, run } = useAction();
  return (
    <Modal title="Add user" onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.post('/users', f), 'User created')) onDone(); }}>
        <Field label="Username"><input className="input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} required minLength={3} autoComplete="off" /></Field>
        <Field label="Password" hint="At least 10 characters."><input className="input" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required minLength={10} autoComplete="new-password" /></Field>
        <Field label="Role"><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="viewer">Viewer (read-only)</option><option value="operator">Operator (control printer)</option><option value="admin">Admin</option></select></Field>
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function ResetPw({ user, onClose }: { user: any; onClose: () => void }) {
  const [pw, setPw] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal title={`Reset password: ${user.username}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.patch(`/users/${user.id}`, { password: pw }), 'Password reset; sessions signed out')) onClose(); }}>
        <Field label="New password" hint="At least 10 characters."><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={10} autoComplete="new-password" /></Field>
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>Reset</button></div>
      </form>
    </Modal>
  );
}

function AccountTab() {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const { busy, run } = useAction();
  const { logout } = useAuth();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.next !== f.confirm) return toast.error('New passwords do not match');
    if (await run(() => api.post('/users/me/password', { current: f.current, next: f.next }), 'Password changed. Other sessions were signed out.')) setF({ current: '', next: '', confirm: '' });
  }
  return (
    <Panel title="Change password" icon={<UserCog size={18} />} collapsible={false}>
      <form onSubmit={submit} className="max-w-sm space-y-4">
        <Field label="Current password"><input className="input" type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required autoComplete="current-password" /></Field>
        <Field label="New password" hint="At least 10 characters."><input className="input" type="password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required minLength={10} autoComplete="new-password" /></Field>
        <Field label="Confirm new password"><input className="input" type="password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} required autoComplete="new-password" /></Field>
        <div className="flex gap-2"><button className="btn btn-primary" disabled={busy}>Change password</button><button type="button" className="btn" onClick={() => logout()}>Sign out</button></div>
      </form>
    </Panel>
  );
}

function AppearanceTab() {
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('cc2-theme') || 'dark'; } catch { return 'dark'; } });
  function apply(t: string) {
    setTheme(t);
    document.documentElement.classList.toggle('dark', t === 'dark');
    try { localStorage.setItem('cc2-theme', t); } catch { /* ignore */ }
  }
  return (
    <Panel title="Appearance" icon={<Palette size={18} />} collapsible={false}>
      <div className="flex gap-2">
        <button className={`btn ${theme === 'dark' ? 'btn-primary' : ''}`} onClick={() => apply('dark')}>Dark (default)</button>
        <button className={`btn ${theme === 'light' ? 'btn-primary' : ''}`} onClick={() => apply('light')}>Light</button>
      </div>
    </Panel>
  );
}

export { errorMessage };
