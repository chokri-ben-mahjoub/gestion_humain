import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, keepSession, refreshSession, request, watchSessionLost, type Page, type Session, type User } from './api';

interface Auth {
  user: User | null;
  loading: boolean;
  signIn: (body: { email: string; password: string }) => Promise<void>;
  signOut: () => Promise<void>;
  changePassword: (body: { currentPassword: string; newPassword: string }) => Promise<void>;
}

const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  useEffect(() => {
    // Le cache est vidé à chaque changement de compte.
    watchSessionLost(() => { queryClient.clear(); setSession(null); });
    refreshSession().then((s) => { setSession(s); setLoading(false); });
  }, [queryClient]);

  const auth: Auth = {
    user: session?.user ?? null,
    loading,
    async signIn(body) {
      const next = await request<Session>('/auth/login', body);
      queryClient.clear();
      setSession(keepSession(next));
    },
    async changePassword(body) {
      setSession(keepSession(await api<Session>('/auth/password', body)));
    },
    async signOut() {
      await request('/auth/logout', undefined, 'POST');
      queryClient.clear();
      setSession(keepSession(null));
    },
  };
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}

/** Dit si une page est ouverte au rôle de la personne connectée. */
export function useOpenPage(): (page: Page) => boolean {
  const { user } = useAuth();
  return (page) => !user?.closedPages?.includes(page);
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('AuthProvider manquant');
  return auth;
}
