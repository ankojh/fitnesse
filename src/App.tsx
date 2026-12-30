import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { BrowserRouter, NavLink, Route, Routes } from "react-router";
import type { Me } from "../shared/types";
import { api } from "./lib/api";
import { HomePage, PatternsPage, PrivacyPage, SettingsPage } from "./pages";

function Shell() {
  const queryClient = useQueryClient();
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: api.getMe });
  const sentTimeZone = useRef(false);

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

  return (
    <>
      <header className="app-header">
        <div className="app-header__inner">
          <span className="brand">Fitnesse</span>
          {me?.mode === "demo" && (
            <span className="demo-label">Demo data</span>
          )}
          <nav className="app-nav" aria-label="Main">
            <NavLink to="/" end>
              Now
            </NavLink>
            <NavLink to="/patterns">Patterns</NavLink>
            <NavLink to="/settings">Settings</NavLink>
            <NavLink to="/privacy">Privacy</NavLink>
          </nav>
        </div>
      </header>
      <main className="app-main">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/patterns" element={<PatternsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
        </Routes>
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
