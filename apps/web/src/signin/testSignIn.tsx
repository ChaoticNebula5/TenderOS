import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { vi } from "vitest";

import { AuthProvider } from "../auth/AuthContext";
import { RequireAuth } from "../auth/RequireAuth";
import { accessTokenOf, membership, person } from "../auth/testPeople";
import { AppShell } from "../shell/AppShell";
import { SignInScreens } from "./SignInScreens";

// Tests only: the sign-in and sign-up pages as App.tsx has them, with the real
// provider, guard, shell and client. Only the network is made up, with the
// window's width and motion, which jsdom does not have.

export const ENTRY_KEY = "tenderos.last_person";
export const ASHA = {
  email: "asha.rao@coastalinfra.in",
  name: "Asha Rao",
  organisation: "Coastal Infra Projects",
};
// What the tests type as a password, and ones that are not it.
export const PHRASE = "a long made up sentence";
export const NOT_THE_PHRASE = "not the right sentence";
export const TOO_SHORT = "short";

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

export const accountOf = (name: string, email = ASHA.email, organisation = ASHA.organisation) =>
  person({ email, display_name: name }, [membership({ organization_name: organisation })]);

type Answer = () => Response | Promise<Response>;

// The api, answering as it does for Asha. `sent` holds what a form sent.
export function fakeApi(changes: Record<string, Answer> = {}) {
  const sent: { path: string; body: unknown }[] = [];
  const answers: Record<string, Answer> = {
    "/auth/refresh": () => json(401, {}),
    "/auth/login": () => json(200, { access_token: accessTokenOf("u1") }),
    "/auth/register": () => json(201, { access_token: accessTokenOf("u1") }),
    "/auth/me": () => json(200, accountOf(ASHA.name)),
    ...changes,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url);
    if (typeof init.body === "string") sent.push({ path: pathname, body: JSON.parse(init.body) });
    return answers[pathname]();
  });
  return { sent, answers };
}

// An answer that waits until the test gives it.
export function held() {
  let give: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => (give = resolve));
  return { promise, answer: (response: Response) => act(async () => give(response)) };
}

// matchMedia for a window this wide, for a person who has asked for less motion
// or has not.
export function stubWindow({ width = 1440, lessMotion = false } = {}): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.split(" and ").every((part) => {
      const least = /^\(min-width: (\d+)px\)$/.exec(part);
      if (least) return width >= Number(least[1]);
      if (part === "(prefers-reduced-motion: no-preference)") return !lessMotion;
      throw new Error(`This window was not asked about ${part} before.`);
    }),
  }));
  // The shell watches its header's height.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
}

type Entry = string | { pathname: string; state: unknown };

// What came with the address, out of sight: the router's state at this moment.
let carried: unknown;
export const cameAlong = () => carried;

// Opens the page, and waits for the provider's first look for a session.
export async function openPage(entry: Entry = "/sign-in") {
  cleanup();
  const Where = () => {
    carried = useLocation().state;
    return null;
  };
  const { container } = render(
    <MemoryRouter initialEntries={[entry]}>
      <AuthProvider>
        <Where />
        <SignInScreens />
        <Routes>
          <Route path="/sign-in" element={null} />
          <Route path="/sign-up" element={null} />
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route path="/" element={<main>the home page</main>} />
            <Route path="/review" element={<main>the review</main>} />
          </Route>
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  return container;
}

// One change event a field, not a key at a time: typing took most of a test's
// time, and under a full run's load that alone went past its limit.
export function fill(values: Record<string, string>): void {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

export async function press(name: string): Promise<void> {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
}
