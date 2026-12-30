import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { setUnauthorizedHandler } from "./lib/api";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/now.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

setUnauthorizedHandler(() => {
  queryClient.clear();
  window.location.reload();
});

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing root element");

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
