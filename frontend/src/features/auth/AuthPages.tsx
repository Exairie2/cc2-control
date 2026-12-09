import { FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';

export default function AuthPage() {
  const { user, setupRequired, login, setup } = useAuth();
  const nav = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (setupRequired && password !== confirm) return setError('Passwords do not match');
    setBusy(true);
    try {
      await (setupRequired ? setup(username, password) : login(username, password));
      nav('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-full place-items-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-lg bg-panel p-6 shadow-xl ring-1 ring-line/60">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-lg bg-accent font-black text-white">C2</div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">CC2 Control</h1>
            <p className="text-xs text-mute">{setupRequired ? 'Create the first admin account' : 'Sign in to continue'}</p>
          </div>
        </div>
        <label className="block"><span className="label">Username</span>
          <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required minLength={3} autoFocus />
        </label>
        <label className="block"><span className="label">Password</span>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setupRequired ? 'new-password' : 'current-password'} required minLength={setupRequired ? 10 : 1} />
          {setupRequired && <span className="mt-1 block text-xs text-mute">At least 10 characters.</span>}
        </label>
        {setupRequired && (
          <label className="block"><span className="label">Confirm password</span>
            <input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        {error && <p className="rounded-md bg-bad/15 p-2 text-sm text-bad" role="alert">{error}</p>}
        <button className="btn btn-primary w-full" disabled={busy}>{busy ? 'Please wait…' : setupRequired ? 'Create admin account' : 'Sign in'}</button>
      </form>
    </div>
  );
}
