import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { setUnauthorizedHandler } from "./lib/api";
import {
  LiveProvider,
  stopLiveEverywhere,
} from "./live/LiveProvider";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/now.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

setUnauthorizedHandler(() => {
  stopLiveEverywhere();
  queryClient.clear();
  window.location.reload();
});

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing root element");

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LiveProvider>
        <App />
      </LiveProvider>
    </QueryClientProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Push setup explains when the browser cannot register it.
    });
  });
}
