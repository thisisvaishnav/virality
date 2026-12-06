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
import { api } from "./api.js";

interface AuthContextValue {
  session: AuthSessionDto | null;
  actor: SessionActorDto | null;
  loading: boolean;
  refreshSession: () => Promise<AuthSessionDto | null>;
  setSession: (next: AuthSessionDto | null) => void;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<AuthSessionDto | null>(null);
  const [loading, setLoading] = useState(true);
  const generationRef = useRef(0);

  const setSession = useCallback((next: AuthSessionDto | null) => {
    generationRef.current += 1;
    setSessionState(next);
    setLoading(false);
  }, []);

  const refreshSession = useCallback(async () => {
    const startGen = generationRef.current;
    try {
      const me = await api.getMe();
      if (generationRef.current === startGen) {
        setSessionState(me);
      }
      return me;
    } catch {
      if (generationRef.current === startGen) {
        setSessionState(null);
      }
      return null;
    } finally {
      if (generationRef.current === startGen) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const switchWorkspace = useCallback(async (workspaceId: string) => {
    const startGen = generationRef.current;
    const updated = await api.switchWorkspace(workspaceId);
    if (generationRef.current === startGen) {
      generationRef.current += 1;
      setSessionState(updated);
    }
  }, []);

  const logout = useCallback(async () => {
    await api.logout();
    generationRef.current += 1;
    setSessionState(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        actor: session?.actor ?? null,
        loading,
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

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
