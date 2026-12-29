import { Link, NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { Wordmark } from "../components/Wordmark";
import { GateDecisions } from "../gates/GateDecisions";
import { AccountMenu } from "./AccountMenu";
import { DecisionLine } from "./DecisionLine";
import { useRememberedPersonFollows } from "../signin/useRememberedPersonFollows";
import { UploadsProvider } from "../uploads/UploadsProvider";
import { StatusRegion } from "./StatusRegion";
import { UploadLine } from "./UploadLine";
import "./AppShell.css";

// The app shell (DESIGN.md Layout, "Header"): the header, the page under it,
// the status region, and what outlives the page it was started on: the
// reviews' decisions and the files being added. The files' line under the
// header (UploadLine) leaves out a bid whose card the page shows, as Home's
// "Add the tender documents" does. Rendered once, by App.tsx's layout route,
// for every signed-in screen; the sign-in pages sit outside it.
//
// The nav lists a page once that page is rebuilt: Knowledge is still to come.
//
// What the specs need of it (AppShell.test.tsx checks it, with the account
// menu closed, no decision to tell about and no file on its way):
// - Everything here is OUTSIDE each screen's own <main>: golden-path.spec.ts
//   counts `main > section` and reads `main strong` and `main li`.
// - No heading, <section>, <aside>, <table>, <input> or <select>, which specs
//   look for across the whole page, and one <button>, the account button.

export function AppShell() {
  const { meResponse } = useAuth();
  useRememberedPersonFollows();

  return (
    <div className="app-shell">
      <StatusRegion>
        <GateDecisions>
          <UploadsProvider>
            <a className="skip-link" href="#content">
              Skip to content
            </a>
            <header className="header">
              <Link to="/" className="header__home">
                <Wordmark />
              </Link>
              {/* A row of its own on a phone, which may scroll sideways. */}
              <nav className="header__nav" aria-label="Main" data-scroll-x>
                <NavLink to="/" className="header__link">
                  Home
                </NavLink>
                <NavLink to="/bids" className="header__link">
                  Bids
                </NavLink>
                <NavLink to="/talent" className="header__link">
                  Talent
                </NavLink>
              </nav>
              {meResponse && <AccountMenu me={meResponse} />}
            </header>
            <DecisionLine />
            <UploadLine />
            <Outlet />
          </UploadsProvider>
        </GateDecisions>
      </StatusRegion>
    </div>
  );
}

// How wide the page is. "home" and "page" are the canvas's frame; "window" is
// for a page that ends in a finish bar, whose line runs across the window: the
// page puts the frame around what is above it. "bid" keeps today's wide column
// until the bid's own screens are rebuilt.
type PageWidth = "home" | "page" | "window" | "bid";

const WIDTH_CLASS: Readonly<Record<PageWidth, string>> = {
  home: "frame frame--home",
  page: "frame",
  window: "frame-window",
  bid: "page page--bid",
};

// The content column, and the skip link's target. A layout of its own (not
// part of AppShell) because a bid's screens put the workflow nav between the
// header and this column: TenderLayout renders the nav, then this. tabIndex -1
// makes it a focusable skip target without adding a Tab stop (DESIGN.md: no
// tabIndex above 0).
export function PageContent({ width = "page" }: { width?: PageWidth }) {
  return (
    <div id="content" className={WIDTH_CLASS[width]} tabIndex={-1}>
      <Outlet />
    </div>
  );
}
