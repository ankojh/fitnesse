import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  BrowserRouter,
  NavLink,
  Route,
  Routes,
  useLocation,
} from "react-router";
import type { Me } from "../shared/types";
import { api } from "./lib/api";
import {
  HomePage,
  PatternsPage,
  PrivacyPage,
  SettingsPage,
  SignedOutPage,
} from "./pages";

function SignOutButton() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function handleSignOut() {
    setBusy(true);
    try {
      await api.logout();
    } catch {
      // The local state is cleared below regardless.
    } finally {
      queryClient.clear();
      window.location.assign("/");
    }
  }

  return (
    <button
      type="button"
      className="button button--ghost button--small"
      disabled={busy}
      onClick={() => {
        void handleSignOut();
      }}
    >
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}

function Shell() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: api.getMe });
  const sentTimeZone = useRef(false);
  const previousEmail = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (sentTimeZone.current) return;
    if (!me?.settings || me.settings.timeZone !== null) return;
    sentTimeZone.current = true;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    api
      .patchSettings({ timeZone })
      .then((settings) => {
        queryClient.setQueryData<Me>(["me"], (old) =>
          old ? { ...old, settings } : old,
        );
      })
      .catch(() => {
        sentTimeZone.current = false;
      });
  }, [me, queryClient]);

  useEffect(() => {
    if (!me) return;
    const email = me.user?.email ?? null;
    if (
      previousEmail.current !== undefined &&
      previousEmail.current !== email
    ) {
      queryClient.clear();
    }
    previousEmail.current = email;
  }, [me, queryClient]);

  if (!me) {
    return (
      <>
        <header className="app-header">
          <div className="app-header__inner">
            <span className="brand">Fitnesse</span>
          </div>
        </header>
        <main className="app-main">
          <p className="placeholder">Loading…</p>
        </main>
      </>
    );
  }

  const signedOut = me.mode === "live" && !me.user;
  const onPrivacy = location.pathname === "/privacy";

  return (
    <>
      <header className="app-header">
        <div className="app-header__inner">
          <span className="brand">Fitnesse</span>
          {me.mode === "demo" && (
            <span className="demo-label">Demo data</span>
          )}
          {!signedOut && (
            <nav className="app-nav" aria-label="Main">
              <NavLink to="/" end>
                Now
              </NavLink>
              <NavLink to="/patterns">Patterns</NavLink>
              <NavLink to="/settings">Settings</NavLink>
              <NavLink to="/privacy">Privacy</NavLink>
            </nav>
          )}
          {me.mode === "live" && me.user && <SignOutButton />}
        </div>
      </header>
      <main className="app-main">
        {signedOut && !onPrivacy ? (
          <SignedOutPage me={me} />
        ) : (
          <Routes>
            <Route path="/" element={<HomePage me={me} />} />
            <Route path="/patterns" element={<PatternsPage />} />
            <Route path="/settings" element={<SettingsPage me={me} />} />
            <Route path="/privacy" element={<PrivacyPage />} />
          </Routes>
        )}
      </main>
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}
