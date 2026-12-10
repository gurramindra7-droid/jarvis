import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth/AuthContext.jsx';
import CinematicIntro, { introSeen } from './intro/CinematicIntro.jsx';
import LoginPage from './pages/LoginPage.jsx';
import AppShell from './layout/AppShell.jsx';
import AssistantPage from './pages/AssistantPage.jsx';
import LibraryPage from './pages/LibraryPage.jsx';
import { Empty, Spinner } from './components/ui.jsx';
import { getServerState, onServerState, pingServer } from './api/client.js';

// Secondary screens are code-split (the 3D upload scene loads only on the upload page).
const AccessPage = lazy(() => import('./pages/AccessPage.jsx'));
const InsightsPage = lazy(() => import('./pages/InsightsPage.jsx'));
const AuditPage = lazy(() => import('./pages/AuditPage.jsx'));
const UploadPage = lazy(() => import('./upload/UploadPage.jsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.jsx'));

function Loading() {
  return <div className="center" style={{ minHeight: '60vh' }}><Spinner lg /></div>;
}

/** Route guard: signed in (and optionally holding a permission). The server enforces the same rules. */
function Protected({ perm, children }) {
  const { session, loading, can } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (perm && !can(perm)) {
    return (
      <div className="page">
        <Empty icon="lock" title="You don't have access to this page">Ask a company administrator if you need it.</Empty>
      </div>
    );
  }
  return children;
}

/** Calm notice while the API host wakes from sleep (free hosting tiers sleep when idle). */
function ServerBanner() {
  const [state, setState] = useState(getServerState());
  useEffect(() => onServerState(setState), []);
  useEffect(() => { pingServer(); }, []); // start waking a sleeping server as early as possible
  if (state === 'ok') return null;
  return (
    <div className={`server-banner ${state}`} role="status" aria-live="polite">
      {state === 'waking' ? (
        <><Spinner /> Waking up the server… This can take up to a minute after a quiet period.</>
      ) : (
        <>The server is not responding. It may be restarting. <button className="link-btn" onClick={() => pingServer()}>Try again</button></>
      )}
    </div>
  );
}

export default function App() {
  const [showIntro, setShowIntro] = useState(() => !introSeen());
  const endIntro = useCallback(() => setShowIntro(false), []);
  const { session, loading } = useAuth();

  return (
    <>
      <Routes>
        <Route path="/login" element={loading ? <Loading /> : session ? <Navigate to="/app" replace /> : <LoginPage onReplayIntro={() => setShowIntro(true)} />} />
        <Route path="/app" element={<Protected><AppShell /></Protected>}>
          <Route index element={<Navigate to="assistant" replace />} />
          <Route path="assistant" element={<AssistantPage />} />
          <Route path="assistant/:conversationId" element={<AssistantPage />} />
          <Route path="library" element={<Protected perm="docs.read"><LibraryPage /></Protected>} />
          <Route path="upload" element={<Protected perm="docs.upload"><Suspense fallback={<Loading />}><UploadPage /></Suspense></Protected>} />
          <Route path="settings" element={<Suspense fallback={<Loading />}><SettingsPage /></Suspense>} />
          <Route path="settings/:section" element={<Suspense fallback={<Loading />}><SettingsPage /></Suspense>} />
          <Route path="access" element={<Protected perm="members.invite"><Suspense fallback={<Loading />}><AccessPage /></Suspense></Protected>} />
          <Route path="insights" element={<Protected perm="insights.read"><Suspense fallback={<Loading />}><InsightsPage /></Suspense></Protected>} />
          <Route path="audit" element={<Protected perm="audit.read"><Suspense fallback={<Loading />}><AuditPage /></Suspense></Protected>} />
        </Route>
        <Route path="*" element={<Navigate to={session ? '/app' : '/login'} replace />} />
      </Routes>
      {showIntro && <CinematicIntro onDone={endIntro} />}
      <ServerBanner />
    </>
  );
}
