"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { getSafeRedirectPath } from "@/lib/auth-redirect";
import { AUTH_UNAVAILABLE_MESSAGE, authFailureKind } from "@/lib/auth/session-errors";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  needsVerification?: boolean;
};

type AuthContextValue = {
  currentUser: AuthUser | null;
  forgotPassword: (email: string) => Promise<void>;
  resetPassword: (newPassword: string) => Promise<void>;
  loading: boolean;
  authError: string | null;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<AuthUser | null>;
  signup: (fullName: string, email: string, password: string) => Promise<AuthUser>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [supabase] = useState(createClient);
  const lastUser = useRef<AuthUser | null>(null);
  const checkVersion = useRef(0);
  const initialized = useRef(false);

  const applyUser = useCallback((user: Pick<User, "id" | "email" | "user_metadata"> | null) => {
    const next = user ? { id: user.id, name: user.user_metadata?.full_name || "User", email: user.email || "" } : null;
    lastUser.current = next;
    initialized.current = true;
    setCurrentUser(next);
    setAuthError(null);
    setLoading(false);
    return next;
  }, []);

  const refreshUser = useCallback(async () => {
    const version = ++checkVersion.current;
    try {
      // Match the API's signed-token verification. A tab-focus check must not
      // turn an otherwise valid session into a dependency on the /user service.
      // getClaims also lets the SDK refresh an expiring session when necessary.
      const { data, error } = await supabase.auth.getClaims();
      if (version !== checkVersion.current) return lastUser.current;
      if (error) throw error;
      const claims = data?.claims;
      return applyUser(claims?.sub ? { id: claims.sub, email: claims.email, user_metadata: claims.user_metadata ?? {} } : null);
    } catch (error) {
      if (version !== checkVersion.current) return lastUser.current;
      if (authFailureKind(error) === "expired") return applyUser(null);
      initialized.current = true;
      setAuthError(AUTH_UNAVAILABLE_MESSAGE);
      return lastUser.current;
    } finally {
      if (version === checkVersion.current) setLoading(false);
    }
  }, [applyUser, supabase]);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Auth events already carry the user. Calling Auth again inside this
      // callback adds network work and can contend with the SDK's refresh lock.
      // INITIAL_SESSION alone is not signature verification. Wait for the
      // initial getClaims check before trusting cookie contents for the UI.
      if (event === "INITIAL_SESSION") return;
      if ((session?.user && initialized.current) || event === "SIGNED_OUT") {
        checkVersion.current++;
        applyUser(session?.user ?? null);
      }
    });
    void refreshUser();
    const recheck = () => { if (document.visibilityState === "visible") void refreshUser(); };
    window.addEventListener("focus", recheck);
    window.addEventListener("online", recheck);

    return () => {
      subscription.unsubscribe();
      checkVersion.current++;
      window.removeEventListener("focus", recheck);
      window.removeEventListener("online", recheck);
    };
  }, [applyUser, refreshUser, supabase]);

  const signup = async (name: string, email: string, password: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(getSafeRedirectPath(new URLSearchParams(window.location.search).get("next")))}`,
        data: {
          full_name: name,
        }
      }
    });

    if (error) throw error;
    if (!data.user) throw new Error("Signup failed");

    const authUser: AuthUser = {
      id: data.user.id,
      name: data.user.user_metadata?.full_name || name,
      email: data.user.email || email
    };
    
    if (data.session) { checkVersion.current++; applyUser(data.user); }
    return { ...authUser, needsVerification: !data.session };
  };

  const login = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) throw error;
    if (!data.user) throw new Error("Login failed");

    const authUser: AuthUser = {
      id: data.user.id,
      name: data.user.user_metadata?.full_name || "User",
      email: data.user.email || email
    };
    
    checkVersion.current++;
    applyUser(data.user);
    return authUser;
  };

  const logout = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    checkVersion.current++;
    applyUser(null);
  };

  const forgotPassword = async (email: string) => {
    const appUrl = window.location.origin;
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${appUrl}/auth/callback?next=${encodeURIComponent("/reset-password")}`,
    });
    if (error) throw error;
  };

  const resetPassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  };

  const value = useMemo<AuthContextValue>(
    () => ({
      currentUser,
      forgotPassword,
      resetPassword,
      loading,
      authError,
      login,
      logout,
      refreshUser,
      signup
    }),
    [currentUser, loading, authError, refreshUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }

  return context;
}
