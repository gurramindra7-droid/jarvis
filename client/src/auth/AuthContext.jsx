import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onUnauthorized } from '../api/client.js';
import { applyAppearance } from '../lib/appearance.js';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null); // /auth/me payload
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState(''); // e.g. "session expired"

  const refresh = useCallback(async () => {
    try {
      const me = await api.me();
      if (me.preferences) applyAppearance(me.preferences);
      setSession(me);
      return me;
    } catch (e) {
      setSession(null);
      if (e.code === 'NO_MEMBERSHIP') setNotice(e.message);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(
    () =>
      onUnauthorized((msg) => {
        setSession((s) => {
          if (s) setNotice(msg || 'Your session has expired. Please sign in again.');
          return null;
        });
      }),
    []
  );

  const value = useMemo(
    () => ({
      session,
      loading,
      notice,
      clearNotice: () => setNotice(''),
      refresh,
      can: (perm) => Boolean(session?.permissions?.includes(perm)),
      async login(email, password) {
        await api.login({ email, password });
        setNotice('');
        return refresh();
      },
      async register(body) {
        await api.register(body);
        setNotice('');
        return refresh();
      },
      async logout() {
        await api.logout().catch(() => {});
        setSession(null);
      },
      async logoutAll() {
        await api.logoutAll();
        setSession(null);
      },
      async switchCompany(id) {
        await api.switchCompany(id);
        return refresh();
      },
    }),
    [session, loading, notice, refresh]
  );

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
