import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from "react";
import type { AuthSessionDto, SessionActorDto } from "../../shared/types.js";
import { ApiClientError, api, subscribeSeatSuspended } from "./api.js";
import { saveActiveWorkspacePreference } from "./auth-helpers.js";
import { readStoredPendingSource } from "./pending-source.js";
import { getSupabaseClient } from "./supabase.js";

interface AuthContextValue {
  session: AuthSessionDto | null;
  actor: SessionActorDto | null;
  identityEmail: string | null;
  loading: boolean;
  suspendedError: string | null;
  refreshSession: () => Promise<AuthSessionDto | null>;
  setSession: (next: AuthSessionDto | null) => void;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function getActorKey(session: AuthSessionDto): string {
  return session.actor.authUserId ?? session.actor.seatId ?? session.actor.userId;
}

function attachStoredPendingSource(session: AuthSessionDto): AuthSessionDto {
  const storedPending = session.pendingSource ?? readStoredPendingSource();
  if (storedPending === session.pendingSource) {
    return session;
  }
  return {
    ...session,
    pendingSource: storedPending
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<AuthSessionDto | null>(null);
  const [identityEmail, setIdentityEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [suspendedError, setSuspendedError] = useState<string | null>(null);
  const generationRef = useRef(0);

  const setSession = useCallback((next: AuthSessionDto | null) => {
    generationRef.current += 1;
    if (next) {
      saveActiveWorkspacePreference(getActorKey(next), next.activeWorkspace.id);
      setSessionState(attachStoredPendingSource(next));
      setIdentityEmail(next.actor.email);
      setSuspendedError(null);
    } else {
      setSessionState(null);
      setIdentityEmail(null);
      setSuspendedError(null);
    }
    setLoading(false);
  }, []);

  const refreshSession = useCallback(async () => {
    const startGen = generationRef.current;
    let supabaseEmail: string | null = null;
    try {
      const supabase = await getSupabaseClient();
      const { data } = await supabase.auth.getSession();
      if (!data.session?.access_token) {
        if (generationRef.current === startGen) {
          setSessionState(null);
          setIdentityEmail(null);
          setSuspendedError(null);
        }
        return null;
      }

      supabaseEmail = data.session.user?.email ?? null;
      let me: AuthSessionDto;
      try {
        me = await api.getMe();
      } catch (err: unknown) {
        if (err instanceof ApiClientError && err.status === 401) {
          me = await api.bootstrap({ pendingSource: readStoredPendingSource() });
        } else {
          throw err;
        }
      }

      const actorKey = getActorKey(me);
      saveActiveWorkspacePreference(actorKey, me.activeWorkspace.id);
      const enriched = attachStoredPendingSource(me);

      if (generationRef.current === startGen) {
        setSessionState(enriched);
        setIdentityEmail(enriched.actor.email ?? supabaseEmail);
        setSuspendedError(null);
      }
      return enriched;
    } catch (err: unknown) {
      if (generationRef.current === startGen) {
        setSessionState(null);
        if (err instanceof ApiClientError && err.code === "SEAT_SUSPENDED") {
          setIdentityEmail(supabaseEmail);
          setSuspendedError(err.message);
        } else {
          setIdentityEmail(null);
          setSuspendedError(null);
        }
      }
      return null;
    } finally {
      if (generationRef.current === startGen) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const unsubscribeSuspended = subscribeSeatSuspended((message) => {
      const nextGen = generationRef.current + 1;
      generationRef.current = nextGen;
      setSessionState(null);
      setSuspendedError(message);
      setLoading(false);
      void getSupabaseClient()
        .then((supabase) => supabase.auth.getSession())
        .then(({ data }) => {
          if (generationRef.current === nextGen) {
            setIdentityEmail(data.session?.user?.email ?? null);
          }
        })
        .catch(() => {
          // Keep existing identityEmail if Supabase session lookup fails
        });
    });

    let active = true;
    let subscription: { unsubscribe: () => void } | null = null;

    void refreshSession();

    void getSupabaseClient()
      .then((supabase) => {
        if (!active) {
          return;
        }
        const { data } = supabase.auth.onAuthStateChange((event) => {
          if (event === "SIGNED_OUT") {
            generationRef.current += 1;
            setSessionState(null);
            setIdentityEmail(null);
            setSuspendedError(null);
            setLoading(false);
            return;
          }
          if (event === "TOKEN_REFRESHED" || event === "SIGNED_IN") {
            if (
              typeof window !== "undefined" &&
              (window.location.pathname === "/auth/callback" ||
                window.location.pathname === "/reset-password" ||
                window.location.pathname === "/accept-invite")
            ) {
              return;
            }
            void refreshSession();
          }
        });
        subscription = data.subscription;
      })
      .catch(() => {
        // Ignore config errors on mount; refreshSession already cleared loading
      });

    return () => {
      active = false;
      unsubscribeSuspended();
      subscription?.unsubscribe();
    };
  }, [refreshSession]);

  const switchWorkspace = useCallback(async (workspaceId: string) => {
    const startGen = generationRef.current;
    const updated = await api.switchWorkspace(workspaceId);
    saveActiveWorkspacePreference(getActorKey(updated), updated.activeWorkspace.id);
    if (generationRef.current === startGen) {
      generationRef.current += 1;
      setSessionState(attachStoredPendingSource(updated));
      setIdentityEmail(updated.actor.email);
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      const supabase = await getSupabaseClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore Supabase client signOut errors
    }
    generationRef.current += 1;
    setSessionState(null);
    setIdentityEmail(null);
    setSuspendedError(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        actor: session?.actor ?? null,
        identityEmail,
        loading,
        suspendedError,
        refreshSession,
        setSession,
        switchWorkspace,
        logout
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
