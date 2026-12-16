"use client";

import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";
import type { AccountSession } from "@/app/lib/account";

type AccountSessionContextValue = {
  session: AccountSession | null;
  loading: boolean;
  refreshSession: () => Promise<void>;
  updateSessionLocally: (updater: (prev: AccountSession | null) => AccountSession | null) => void;
};

const AccountSessionContext = createContext<AccountSessionContextValue | null>(null);

async function loadAccountSession(): Promise<AccountSession | null> {
  try {
    const res = await fetch("/api/account/session");
    if (!res.ok) return null;
    return await res.json() as AccountSession;
  } catch {
    return null;
  }
}

export function AccountSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AccountSession | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    setSession(await loadAccountSession());
    setLoading(false);
  }, []);

  const updateSessionLocally = useCallback((updater: (prev: AccountSession | null) => AccountSession | null) => {
    setSession(updater);
  }, []);

  useEffect(() => {
    let active = true;
    void loadAccountSession().then((data) => {
      if (!active) return;
      setSession(data);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <AccountSessionContext.Provider value={{ session, loading, refreshSession, updateSessionLocally }}>
      {children}
    </AccountSessionContext.Provider>
  );
}

export function useAccountSession() {
  const ctx = useContext(AccountSessionContext);
  if (!ctx) {
    throw new Error("useAccountSession must be used within an AccountSessionProvider");
  }
  return ctx;
}
