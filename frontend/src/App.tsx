import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import { Toasts } from './components/ui';
import AuthPage from './features/auth/AuthPages';
import Dashboard from './features/dashboard/Dashboard';
import FilesPage from './features/files/FilesPage';
import HistoryPage from './features/history/HistoryPage';
import MachinePage from './features/machine/MachinePage';
import TerminalPage from './features/terminal/TerminalPage';
import SettingsPage from './features/settings/SettingsPage';
import WebcamPage from './features/webcam/WebcamPage';
import { useAuth } from './lib/auth';

function Protected({ children }: { children: JSX.Element }) {
  const { ready, user } = useAuth();
  if (!ready) return <div className="grid h-full place-items-center text-mute">Loading…</div>;
  return user ? children : <Navigate to="/login" replace />;
}

export default function App() {
  const bootstrap = useAuth((s) => s.bootstrap);
  const ready = useAuth((s) => s.ready);
  useEffect(() => {
    try { if (localStorage.getItem('cc2-theme') === 'light') document.documentElement.classList.remove('dark'); } catch { /* ignore */ }
    bootstrap().catch(() => useAuth.setState({ ready: true }));
  }, [bootstrap]);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={ready ? <AuthPage /> : <div className="grid h-full place-items-center text-mute">Loading…</div>} />
        <Route element={<Protected><Layout /></Protected>}>
          <Route index element={<Dashboard />} />
          <Route path="webcam" element={<WebcamPage />} />
          <Route path="history" element={<HistoryPage />} />
          <Route path="files" element={<FilesPage />} />
          <Route path="terminal" element={<TerminalPage />} />
          <Route path="machine" element={<MachinePage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toasts />
    </BrowserRouter>
  );
}
