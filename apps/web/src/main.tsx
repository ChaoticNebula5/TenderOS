import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./index.css";
import "./styles/layout.css";
import App from "./App.tsx";
import { followOtherTabs } from "./theme/themeChoice";

followOtherTabs();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
