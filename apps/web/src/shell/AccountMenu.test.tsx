import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { expectBusy } from "../components/ui/testBusy";
import { AppShell, PageContent } from "./AppShell";

// The menu's own behaviour, in the real header with a stand-in session. What a
// switch does to the app is in organizationSwitch.test.tsx, signing out end to
// end in logOut.test.tsx, and the same keys in a real browser in
// e2e/shell.spec.ts.

const FIRST = membership({ organization_id: "org-1", organization_name: "Konark Infra" });
const SECOND = membership({
  organization_id: "org-2",
  organization_name: "Asha's own",
  role: "admin",
});

afterEach(() => {
  cleanup();
});

function Page() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <main>
      <p>at {pathname}</p>
      <button type="button">Create bid</button>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </main>
  );
}

// The browser's own Back and Forward: no press lands on the page, so focus
// stays where it was.
let travel: (steps: number) => void = () => {};
function Browser() {
  const navigate = useNavigate();
  travel = (steps) => act(() => void navigate(steps));
  return null;
}

function setUp({
  memberships = [FIRST],
  organizationId = "org-1",
  path = "/",
  logout = async () => {},
}: {
  memberships?: (typeof FIRST)[];
  organizationId?: string;
  path?: string;
  logout?: () => Promise<void>;
} = {}) {
  const selectOrganization = vi.fn();
  render(
    <MemoryRouter initialEntries={["/before", path]}>
      <Browser />
      <AuthContext.Provider
        value={{
          meResponse: person({ display_name: "Asha Rao" }, memberships),
          organizationId,
          selectOrganization,
          refresh: async () => {},
          logout,
          loggedOut: false,
        }}
      >
        <Routes>
          <Route element={<AppShell />}>
            <Route element={<PageContent />}>
              <Route path="*" element={<Page />} />
            </Route>
          </Route>
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  return { user: userEvent.setup(), selectOrganization };
}

const accountButton = () => screen.getByRole("button", { name: "AR, account: Asha Rao" });
const panel = () => document.getElementById(accountButton().getAttribute("aria-controls") ?? "");
const organizationList = () =>
  screen.getByRole("combobox", { name: "Organisation you are working in" });

describe("the account menu", () => {
  it("opens from its button and closes from it, and says which", async () => {
    const { user } = setUp();
    const button = accountButton();
    expect(button).toHaveTextContent(/^AR$/);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).not.toHaveAttribute("aria-controls");
    expect(screen.queryByText("Asha Rao")).toBeNull();

    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(panel()).toContainElement(screen.getByText("Asha Rao"));
    expect(button).toHaveFocus();

    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Asha Rao")).toBeNull();
  });

  it("says who the person is, and their role in the organisation shown", async () => {
    const { user } = setUp({ memberships: [FIRST, SECOND], organizationId: "org-2" });
    await user.click(accountButton());
    expect(screen.getByText("Admin at Asha's own")).toBeInTheDocument();
  });

  it("is in Tab's path right after its button, and Tab past its end closes it", async () => {
    const { user } = setUp({ memberships: [FIRST, SECOND] });
    await user.click(accountButton());

    for (const stop of [
      screen.getByRole("link", { name: "Organisation and your account" }),
      organizationList(),
      ...["System", "Light", "Dark", "Sign out"].map((name) =>
        screen.getByRole("button", { name }),
      ),
    ]) {
      await user.tab();
      expect(stop).toHaveFocus();
      expect(panel()).not.toBeNull();
    }

    await user.tab();
    expect(screen.getByRole("button", { name: "Create bid" })).toHaveFocus();
    expect(accountButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes when Shift+Tab leaves it", async () => {
    const { user } = setUp();
    await user.click(accountButton());

    await user.tab({ shift: true });

    expect(screen.getByRole("link", { name: "Talent" })).toHaveFocus();
    expect(accountButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape and gives focus back to its button, from inside it or not", async () => {
    const { user } = setUp();
    await user.click(accountButton());
    await user.click(screen.getByRole("button", { name: "Dark" }));
    await user.keyboard("{Escape}");
    expect(accountButton()).toHaveFocus();
    expect(accountButton()).toHaveAttribute("aria-expanded", "false");

    // Focus on the page body, where a click on the panel's own text puts it.
    await user.click(accountButton());
    (document.activeElement as HTMLElement).blur();
    await user.keyboard("{Escape}");
    expect(accountButton()).toHaveFocus();
    expect(accountButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("leaves focus where it is on Escape while closed", async () => {
    const { user } = setUp();
    const other = screen.getByRole("button", { name: "Create bid" });
    other.focus();
    await user.keyboard("{Escape}");
    expect(other).toHaveFocus();
  });

  it("closes on a press outside it, on a control or on plain text, not inside", async () => {
    const { user } = setUp();
    for (const outside of [
      screen.getByText("at /"),
      screen.getByRole("button", { name: "Create bid" }),
    ]) {
      await user.click(accountButton());
      await user.click(screen.getByText("Asha Rao"));
      expect(accountButton()).toHaveAttribute("aria-expanded", "true");

      await user.click(outside);
      expect(accountButton()).toHaveAttribute("aria-expanded", "false");
    }
    expect(screen.getByRole("button", { name: "Create bid" })).toHaveFocus();
  });

  it.each([
    ["another window", null],
    ["the page body", document.body],
  ])("stays open when focus goes to %s", async (_where, next) => {
    const { user } = setUp();
    await user.click(accountButton());

    fireEvent(accountButton(), createEvent.focusOut(accountButton(), { relatedTarget: next }));

    expect(accountButton()).toHaveAttribute("aria-expanded", "true");
  });
});

describe("the account menu when the page changes under it", () => {
  const isOpen = () => accountButton().getAttribute("aria-expanded") === "true";

  it("closes on Back and on Forward, and focus inside it goes to its button", async () => {
    const { user } = setUp({ path: "/talent" });
    for (const [steps, where] of [
      [-1, "at /before"],
      [1, "at /talent"],
    ] as const) {
      await user.click(accountButton());
      await user.tab();
      expect(screen.getByRole("link", { name: "Organisation and your account" })).toHaveFocus();

      travel(steps);

      expect(screen.getByText(where)).toBeInTheDocument();
      expect(isOpen()).toBe(false);
      expect(accountButton()).toHaveFocus();
    }
  });

  it("leaves focus alone when it was not in the menu", async () => {
    const { user } = setUp({ path: "/talent" });
    await user.click(accountButton());
    (document.activeElement as HTMLElement).blur();

    travel(-1);

    expect(isOpen()).toBe(false);
    expect(document.body).toHaveFocus();
  });

  it("closes on Back after an organisation was chosen, which itself leaves it open", async () => {
    const { user } = setUp({ memberships: [FIRST, SECOND], path: "/talent" });
    await user.click(accountButton());
    await user.selectOptions(organizationList(), "org-2");
    expect(screen.getByText("at /")).toBeInTheDocument();
    expect(isOpen()).toBe(true);

    travel(-1);

    expect(screen.getByText("at /talent")).toBeInTheDocument();
    expect(isOpen()).toBe(false);
  });
});

describe("the organisation list in the menu", () => {
  it("is not there for a person in one organisation", async () => {
    const { user } = setUp();
    await user.click(accountButton());
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("shows the organisation being worked in, and says what choosing one does", async () => {
    const { user } = setUp({ memberships: [FIRST, SECOND], organizationId: "org-2" });
    await user.click(accountButton());

    const list = organizationList();
    expect(list).toHaveValue("org-2");
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(list).toHaveAccessibleDescription(
      "Choosing one opens its Home page. TenderOS remembers the one you last picked.",
    );
  });

  it("opens Home, says so, and stays open with focus on the list", async () => {
    const { user, selectOrganization } = setUp({
      memberships: [FIRST, SECOND],
      path: "/talent",
    });
    await user.click(accountButton());
    await user.selectOptions(organizationList(), "org-2");

    expect(selectOrganization).toHaveBeenCalledExactlyOnceWith("org-2");
    expect(screen.getByText("at /")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^Now in Asha's own$/);
    expect(accountButton()).toHaveAttribute("aria-expanded", "true");
    expect(organizationList()).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("at /talent")).toBeInTheDocument();
  });

  it("adds no step to Back when Home is already open", async () => {
    const { user } = setUp({ memberships: [FIRST, SECOND], path: "/" });
    await user.click(accountButton());
    await user.selectOptions(organizationList(), "org-2");

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByText("at /before")).toBeInTheDocument();
  });
});

describe("Sign out in the menu", () => {
  it("is busy only while signing out runs, and closing the menu does not stop it", async () => {
    let finish: () => void = () => {};
    const logout = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { user } = setUp({ logout });
    await user.click(accountButton());

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(logout).toHaveBeenCalledTimes(1);
    expectBusy(screen.getByRole("button", { name: "Signing out..." }));
    expect(screen.getByRole("button", { name: "Signing out..." })).toHaveFocus();

    await user.keyboard("{Escape}");
    await user.click(accountButton());
    expectBusy(screen.getByRole("button", { name: "Signing out..." }));

    finish();
    expect(await screen.findByRole("button", { name: "Sign out" })).toBeEnabled();
    expect(logout).toHaveBeenCalledTimes(1);
  });
});
