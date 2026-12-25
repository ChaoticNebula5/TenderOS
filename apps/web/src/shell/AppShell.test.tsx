import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import { AuthContext } from "../auth/authContextValue";
import { person } from "../auth/testPeople";
import { AppShell, PageContent } from "./AppShell";
import { TenderLayout } from "./TenderLayout";

// Guards the shell side of the specs' page-wide locators (golden-path.spec.ts
// above all). If one of these elements appears in the shell, a spec line that
// scans the whole page can match it, several of them silently: they count and
// parse every <li>. The account menu is closed here, as it is for every spec
// that does not open it. AccountMenu.test.tsx covers the menu.

afterEach(() => {
  cleanup();
});

function renderShellAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthContext.Provider
        value={{
          meResponse: person(),
          organizationId: "org-1",
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <Routes>
          <Route element={<AppShell />}>
            <Route element={<PageContent />}>
              <Route path="/" element={<main>home screen</main>} />
              <Route path="/bids" element={<main>bids screen</main>} />
              <Route path="/talent" element={<main>talent screen</main>} />
              <Route path="/talent/import" element={<main>import screen</main>} />
              {/* The Bid page: in the frame, with no strip (App.tsx). */}
              <Route path="/tenders/:tenderId" element={<main>bid screen</main>} />
            </Route>
            <Route element={<TenderLayout />}>
              <Route path="/tenders/:tenderId/documents" element={<main>documents screen</main>} />
              <Route
                path="/tenders/:tenderId/requirements"
                element={<main>requirements screen</main>}
              />
            </Route>
          </Route>
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

// Everything the shell drew, i.e. the page minus the screen's own column.
function shellParts(container: HTMLElement): Element[] {
  return [...container.querySelectorAll(".app-shell > *, .workflow-nav")].filter(
    (el) => el.id !== "content",
  );
}

const FORBIDDEN =
  "strong, ul, li, aside, table, section, h1, h2, h3, h4, h5, h6, input, select, fieldset";

describe("AppShell", () => {
  it.each(["/", "/tenders/t1", "/tenders/t1/requirements"])(
    "at %s contains none of the elements the E2E scans page-wide",
    (path) => {
      const { container } = renderShellAt(path);
      const parts = shellParts(container);
      expect(parts.length).toBeGreaterThan(2);
      const found = parts.flatMap((el) => [...el.querySelectorAll(FORBIDDEN)]);
      expect(found.map((el) => el.tagName)).toEqual([]);
    },
  );

  it.each(["/", "/tenders/t1", "/tenders/t1/requirements"])(
    "at %s has one button, the account button, in the header",
    (path) => {
      const { container } = renderShellAt(path);
      const buttons = shellParts(container).flatMap((el) => [...el.querySelectorAll("button")]);
      expect(buttons).toEqual([screen.getByRole("button", { name: "PP, account: Pat Person" })]);
      expect(buttons[0].closest("header")).not.toBeNull();
    },
  );

  it("keeps the shell outside <main>", () => {
    const { container } = renderShellAt("/tenders/t1/requirements");
    const main = container.querySelector("main");
    expect(main).not.toBeNull();
    expect(main!.closest("header, nav")).toBeNull();
    expect(main!.querySelector("header, nav")).toBeNull();
  });

  it("has an empty status region from the start", () => {
    renderShellAt("/");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it.each([
    ["/", "Home"],
    ["/bids", "Bids"],
    ["/talent", "Talent"],
    ["/talent/import", "Talent"],
    ["/tenders/t1", null],
  ])(
    "at %s the header's nav lists Home, Bids and Talent, and marks %s current",
    (path, current) => {
      renderShellAt(path);
      const links = within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link");

      expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
        ["Home", "/"],
        ["Bids", "/bids"],
        ["Talent", "/talent"],
      ]);
      const marked = links.filter((link) => link.getAttribute("aria-current") === "page");
      expect(marked.map((link) => link.textContent)).toEqual(current === null ? [] : [current]);
    },
  );

  it("links the wordmark to Home, under the one name TenderOS", () => {
    renderShellAt("/talent");
    expect(screen.getByRole("link", { name: "TenderOS" })).toHaveAttribute("href", "/");
  });

  it("marks only Documents current on the documents page, only Requirements on requirements", () => {
    const current = () =>
      within(screen.getByRole("navigation", { name: "Tender workflow" }))
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.textContent);

    renderShellAt("/tenders/t1/documents");
    expect(current()).toEqual(["Documents"]);
    cleanup();

    renderShellAt("/tenders/t1/requirements");
    expect(current()).toEqual(["Requirements"]);
  });

  it("starts the strip with a link back to the bid's own page, never marked current", () => {
    renderShellAt("/tenders/t1/documents");
    const links = within(screen.getByRole("navigation", { name: "Tender workflow" })).getAllByRole(
      "link",
    );
    expect(links[0]).toHaveTextContent("The bid");
    expect(links[0]).toHaveAttribute("href", "/tenders/t1");
    expect(links[0]).not.toHaveAttribute("aria-current");
    expect(links[1]).toHaveAttribute("href", "/tenders/t1/documents");
  });

  it("has no strip on the bid's own page", () => {
    renderShellAt("/tenders/t1");
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
    expect(screen.getByText("bid screen")).toBeInTheDocument();
  });

  it("shows the workflow nav on the bid pages under it only", () => {
    renderShellAt("/");
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
    cleanup();

    renderShellAt("/tenders/t1/documents");
    expect(screen.getByRole("navigation", { name: "Tender workflow" })).toBeInTheDocument();
  });

  it("points the skip link at the content column", () => {
    const { container } = renderShellAt("/");
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute(
      "href",
      "#content",
    );
    expect(container.querySelector("#content")).toHaveAttribute("tabindex", "-1");
  });
});
