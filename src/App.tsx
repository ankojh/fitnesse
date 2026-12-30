import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  BrowserRouter,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import type { Me } from "../shared/types";
import { api } from "./lib/api";
import { removeBrowserPushSubscription } from "./lib/push";
import { stopLiveEverywhere } from "./live/LiveProvider";
import {
  PrivacyPage,
  SignedOutPage,
} from "./pages";
import { NowPage } from "./pages/NowPage";
import { PatternsPage } from "./pages/PatternsPage";
import { SettingsPage } from "./pages/SettingsPage";

function SignOutButton() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function handleSignOut() {
    setBusy(true);
    stopLiveEverywhere();
    try {
      await removeBrowserPushSubscription();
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

function Header({ me }: { me: Me | null }) {
  const signedOut = me?.mode === "live" && !me.user;
  return (
    <header className="app-header">
      <div className="app-header__inner">
        <span className="brand">Fitnesse</span>
        {me?.mode === "demo" && (
          <span className="demo-label">Demo data</span>
        )}
        {me && !signedOut && (
          <nav className="app-nav" aria-label="Main">
            <NavLink to="/" end>
              Now
            </NavLink>
            <NavLink to="/patterns">Patterns</NavLink>
            <NavLink to="/settings">Settings</NavLink>
            <NavLink to="/privacy">Privacy</NavLink>
          </nav>
        )}
        {me?.mode === "live" && me.user && <SignOutButton />}
      </div>
    </header>
  );
}

function Shell() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    data: me,
    isError,
    refetch,
  } = useQuery({ queryKey: ["me"], queryFn: api.getMe });
  const sentTimeZone = useRef(false);
  const previousEmail = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | { type?: unknown; id?: unknown }
        | null
        | undefined;
      if (!data || typeof data !== "object") return;
      if (data.type === "refresh") {
        void queryClient.invalidateQueries({ queryKey: ["now"] });
        void queryClient.invalidateQueries({ queryKey: ["day"] });
      } else if (data.type === "nudge") {
        const id = typeof data.id === "string" ? data.id : "";
        navigate(id ? `/?nudge=${encodeURIComponent(id)}` : "/");
        void queryClient.invalidateQueries({ queryKey: ["now"] });
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () =>
      navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate, queryClient]);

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
        void queryClient.invalidateQueries({ queryKey: ["now"] });
        void queryClient.invalidateQueries({ queryKey: ["day"] });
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

  useEffect(() => {
    if (me?.mode !== "demo") return;
    const timer = window.setInterval(() => {
      api
        .demoTick()
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ["sync"] });
          void queryClient.invalidateQueries({ queryKey: ["now"] });
          void queryClient.invalidateQueries({ queryKey: ["day"] });
        })
        .catch(() => {
          // The next tick or manual sync will try again.
        });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [me?.mode, queryClient]);

  const onPrivacy = location.pathname === "/privacy";

  if (onPrivacy) {
    return (
      <>
        <Header me={me ?? null} />
        <main className="app-main">
          <PrivacyPage />
        </main>
      </>
    );
  }

  if (!me) {
    return (
      <>
        <Header me={null} />
        <main className="app-main">
          {isError ? (
            <div role="alert">
              <p>Couldn&apos;t load Fitnesse. Check your connection and try again.</p>
              <button
                type="button"
                className="button button--primary"
                onClick={() => {
                  void refetch();
                }}
              >
                Try again
              </button>
            </div>
          ) : (
            <p className="placeholder">Loading…</p>
          )}
        </main>
      </>
    );
  }

  const signedOut = me.mode === "live" && !me.user;

  return (
    <>
      <Header me={me} />
      <main className="app-main">
        {signedOut ? (
          <SignedOutPage me={me} />
        ) : (
          <Routes>
            <Route path="/" element={<NowPage me={me} />} />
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
