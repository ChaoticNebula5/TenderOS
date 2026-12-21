import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthContext } from "../auth/authContextValue";
import { forgetLeftBehind, keepLeftBehind } from "../uploads/leftBehind";
import { Login } from "./Login";

// Phase 4 plan item 2 (decision 0041). fetch is stubbed rather than the
// client module mocked, so the real path runs: client.ts reads Retry-After
// into ApiError.retryAfterSeconds, formatErrorDetail words it, and Login
// shows it.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function loginUnavailable(retryAfter: string | null): Response {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (retryAfter !== null) headers.set("Retry-After", retryAfter);
  return new Response(
    JSON.stringify({
      error: {
        code: "LOGIN_UNAVAILABLE",
        message: "Sign-in is briefly unavailable. Please try again shortly.",
      },
    }),
    { status: 503, headers },
  );
}

function renderLogin() {
  render(
    <MemoryRouter initialEntries={["/login"]}>
      <AuthContext.Provider
        value={{
          meResponse: null,
          organizationId: null,
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <Login />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

// Two buttons are named "Log in": the mode switch and the submit.
function submitButton(): HTMLElement {
  const submit = screen
    .getAllByRole("button", { name: "Log in" })
    .find((button) => button.getAttribute("type") === "submit");
  if (!submit) throw new Error("no submit button named Log in");
  return submit;
}

// Plan item 52: the fields are filled with one change event each, not typed
// a key at a time. Typing them (28 keystrokes, each a timer tick and a
// re-render) took most of each test's time, and under the full suite's load
// that alone ran past the 5 s test timeout (reproduced under CPU load). What
// these tests check is what the page says for a 503, not typing. The submit
// stays a real user click.
async function submitLogin() {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a password" } });
  await userEvent.setup().click(submitButton());
}

describe("login while the API refuses sign-in (503 LOGIN_UNAVAILABLE)", () => {
  it("shows the wait from Retry-After and does not retry on its own", async () => {
    const fetchMock = vi.fn(async () => loginUnavailable("30"));
    vi.stubGlobal("fetch", fetchMock);
    renderLogin();

    await submitLogin();

    expect(
      await screen.findByText("Sign-in is briefly unavailable. Try again in 30 seconds."),
    ).toBeInTheDocument();
    // The message appears only once the submit handler has finished, so a
    // client that retried would have called fetch more than once by now.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(submitButton()).toBeEnabled();
  });

  it("without a readable Retry-After it still says what happened", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => loginUnavailable(null)),
    );
    renderLogin();

    await submitLogin();

    expect(
      await screen.findByText("Sign-in is briefly unavailable. Try again in a moment."),
    ).toBeInTheDocument();
  });
});

describe("files the session's end stopped", () => {
  afterEach(() => {
    forgetLeftBehind();
  });

  it("says nothing when no file was on its way", () => {
    renderLogin();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names those that did not arrive, and those TenderOS may have added", () => {
    keepLeftBehind({ notSent: ["volume 2.pdf", "schedule.xlsx"], maybe: ["volume 1.pdf"] });
    renderLogin();
    expect(screen.getByRole("status")).toHaveTextContent(
      "volume 2.pdf and schedule.xlsx did not arrive. Add them again once you are signed in. " +
        "volume 1.pdf had been sent when the session ended, and TenderOS may have added it. " +
        "Check the bid's documents to see whether it arrived.",
    );
  });
});
