import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { useState } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "../api/client";
import type { BidListItemResponse, GateResponse } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { accessTokenOf, membership, person } from "../auth/testPeople";
import { useAuth } from "../auth/useAuth";
import { GateDecisionPanel } from "../components/GateDecisionPanel";
import { expectBusy, expectFree } from "../components/ui/testBusy";
import { AppShell, PageContent } from "../shell/AppShell";
import { TenderLayout } from "../shell/TenderLayout";
import { ME, decidedGate, decider, noConnection, openGate, refusal } from "./testGates";

// A decision outlives the page it was made on: the real shell, the real
// session, the real panel, and a review screen that moves its panel as the
// app's do. Only the API's answers are made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    me: vi.fn(),
    logout: vi.fn(),
    getTender: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listGates: vi.fn(),
    decideGate: vi.fn(),
    getGate: vi.fn(),
  };
});

const decideGate = vi.mocked(apiClient.decideGate);
const getGate = vi.mocked(apiClient.getGate);
const getTender = vi.mocked(apiClient.getTender);

const PAT = decider(ME, "Pat Person");
const ASHA = decider("u-asha", "Asha Rao");
const TWO = person({ id: ME }, [
  membership(),
  membership({ organization_id: "org-2", organization_name: "Second Org" }),
]);
const BO = person({ id: "u-bo", display_name: "Bo Other" });

// The review as the server has it. Opening the page reads it.
let onServer: GateResponse;
// What was sent or read about a review, and whose token the tab had then.
let asked: string[];
const ask = (what: string) => asked.push(`${what} as ${apiClient.currentUserId()}`);
let putOnScreen: (gate: GateResponse) => void;
const onDecided = vi.fn();

// Above the table while the review is open, below it once it is decided.
function Review() {
  const [gate, setGate] = useState(onServer);
  putOnScreen = setGate;
  const panel = (
    <>
      <h2>Compliance review gate</h2>
      <GateDecisionPanel
        gate={gate}
        onDecided={(updated) => {
          onDecided();
          setGate(updated);
        }}
      />
    </>
  );
  return (
    <main>
      {gate.status === "pending" && panel}
      <p>The table</p>
      {gate.status !== "pending" && panel}
    </main>
  );
}

function Home() {
  return (
    <main>
      home
      <Link to="/tenders/t-1/compliance">To the review</Link>
    </main>
  );
}

function Organization() {
  return <p>showing {useAuth().organizationId ?? "none"}</p>;
}

async function open(path = "/tenders/t-1/compliance"): Promise<UserEvent> {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Organization />
        <SignedIn />
      </AuthProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "PP, account: Pat Person" });
  return user;
}

// The shell is there only while somebody is signed in, as RequireAuth has it.
function SignedIn() {
  const { meResponse, refresh } = useAuth();
  if (!meResponse) return <button onClick={() => void refresh()}>Sign in</button>;
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route element={<PageContent width="home" />}>
          <Route path="/" element={<Home />} />
        </Route>
        <Route path="/tenders/:tenderId" element={<TenderLayout />}>
          <Route path="compliance" element={<Review />} />
          <Route path="team" element={<main>team</main>} />
        </Route>
      </Route>
    </Routes>
  );
}

// A decision whose answer comes when the test says.
function heldBack() {
  let answer: (gate: GateResponse) => void = () => {};
  let refuse: (err: unknown) => void = () => {};
  decideGate.mockImplementationOnce(() => {
    ask("decide");
    return new Promise((resolve, reject) => {
      answer = resolve;
      refuse = reject;
    });
  });
  return {
    answer: (gate: GateResponse) => act(async () => answer(gate)),
    refuse: (err: unknown) => act(async () => refuse(err)),
  };
}

const press = (user: UserEvent, name: string) => user.click(screen.getByRole("button", { name }));
const goHome = async (user: UserEvent) => {
  await user.click(screen.getByRole("link", { name: "Home" }));
  expect(screen.getByText("home")).toBeInTheDocument();
};
const lines = () => screen.queryByRole("region", { name: "How your decision ended" });
const line = async () => within(await screen.findByRole("region", { name: /^How your decision/ }));
const note = () => screen.getByLabelText("Notes (optional)");
const nothingLeft = () => new Promise((done) => setTimeout(done, 20));

beforeEach(() => {
  // jsdom has none, and no layout to observe.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  asked = [];
  apiClient.startSession(accessTokenOf(ME));
  vi.mocked(apiClient.me).mockResolvedValue(TWO);
  vi.mocked(apiClient.listWorkflowRuns).mockResolvedValue([]);
  vi.mocked(apiClient.listGates).mockResolvedValue([]);
  vi.mocked(apiClient.logout).mockImplementation(async () => apiClient.clearTokens());
  getTender.mockResolvedValue({
    name: "Kaveri Metro",
    organization_id: "org-1",
  } as BidListItemResponse);
  getGate.mockImplementation(async () => {
    ask("read");
    return onServer;
  });
  onServer = openGate();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  apiClient.clearTokens();
  localStorage.clear();
});

describe("a person who stays", () => {
  it("sees the decided review, and no line", async () => {
    const user = await open();
    decideGate.mockResolvedValue(decidedGate(PAT, "approve", "Fine."));
    await user.type(note(), "Fine.");
    await press(user, "Approve");

    expect(await screen.findByText("Approved")).toBeInTheDocument();
    await nothingLeft();
    expect(lines()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Your note was not sent:")).toBeNull();
    expect(decideGate).toHaveBeenCalledOnce();
  });

  it("goes on reading who decided first, though the panel has moved", async () => {
    const user = await open();
    decideGate.mockRejectedValue(refusal(409, "GATE_ALREADY_DECIDED"));
    await user.type(note(), "My note");
    onServer = decidedGate(ASHA);
    getTender.mockClear();
    await press(user, "Approve");

    expect(await screen.findByText("Approved")).toBeInTheDocument();
    await nothingLeft();
    // The panel in the new place does not put the review on the page again, and
    // no line was begun for it, which would read the bid's name.
    expect(onDecided).toHaveBeenCalledOnce();
    expect(getTender).not.toHaveBeenCalled();
    const alert = screen.getByText(/^Asha Rao had already approved this review/);
    expect(screen.getByText("The table").compareDocumentPosition(alert)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.getByText("Your note was not sent:").parentElement).toHaveTextContent("My note");
    expect(lines()).toBeNull();
  });

  it("keeps the note they were writing when somebody else decides", async () => {
    const user = await open();
    await user.type(note(), "Half a no");
    act(() => putOnScreen(decidedGate(ASHA)));

    expect(
      await screen.findByText(/^Asha Rao approved this review while you were writing/),
    ).toBeInTheDocument();
    expect(screen.getByText("Your note was not sent:").parentElement).toHaveTextContent(
      "Half a no",
    );
  });

  it("is told nothing when they were writing nothing", async () => {
    await open();
    act(() => putOnScreen(decidedGate(ASHA)));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads that the first note stays when the decision was already there", async () => {
    const user = await open();
    decideGate.mockResolvedValue(decidedGate(PAT, "approve", "First note"));
    await user.type(note(), "Second note");
    await press(user, "Approve");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your decision was already saved, with its first note.",
    );
    expect(screen.getByText("Your note was not sent:").parentElement).toHaveTextContent(
      "Second note",
    );
  });

  it("sends the same decision again under the same key, and a changed one under a new one", async () => {
    const user = await open();
    decideGate.mockRejectedValue(refusal(429, "RATE_LIMITED"));
    for (const typed of ["", "", "x"]) {
      if (typed) await user.type(note(), typed);
      await press(user, "Approve");
      await screen.findByRole("alert");
    }

    const [first, same, changed] = decideGate.mock.calls.map((call) => call[2]);
    expect(same).toBe(first);
    expect(changed).not.toBe(first);
  });

  it("can check again when nobody knows, and is not left waiting", async () => {
    const user = await open();
    // One that is not tried again: the wait is settleDecision.test.ts's.
    decideGate.mockRejectedValue(noConnection());
    getGate.mockRejectedValue(noConnection());
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
    await press(user, "Approve");
    const again = await screen.findByRole("button", { name: "Check again" }, { timeout: 5000 });
    vi.useRealTimers();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the server");

    let found: (gate: GateResponse) => void = () => {};
    getGate.mockReturnValue(new Promise((resolve) => (found = resolve)));
    await user.click(again);
    expectBusy(screen.getByRole("button", { name: "Checking..." }));
    await act(async () => found(decidedGate(PAT)));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(decideGate).toHaveBeenCalledTimes(3);
  });
});

describe("a person who leaves while it is being saved", () => {
  it("reads on the next page that it was saved, aloud and on screen", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    expect(lines()).toBeNull();

    await held.answer(decidedGate(PAT));

    const there = await line();
    expect(there.getByText("Compliance review approved on Kaveri Metro.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Compliance review approved on Kaveri Metro.",
    );
    // It takes no focus.
    expect(screen.getByRole("link", { name: "Home" })).toHaveFocus();
  });

  it("reads it on another page of the same bid, too", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await user.click(screen.getByRole("link", { name: "Team" }));
    await held.answer(decidedGate(PAT));
    expect((await line()).getByText(/^Compliance review approved/)).toBeInTheDocument();
  });

  it("finds the decided review behind the link, and the line gone", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    onServer = decidedGate(PAT);
    await held.answer(onServer);

    await user.click((await line()).getByRole("link", { name: "Open the review" }));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(lines()).toBeNull();
    await waitFor(() => expect(document.getElementById("content")).toHaveFocus());
    // It has been seen.
    await goHome(user);
    await nothingLeft();
    expect(lines()).toBeNull();
  });

  it("finds a refusal and their note in the panel behind the link", async () => {
    const user = await open();
    const held = heldBack();
    await user.type(note(), "Look at R-12 again");
    await press(user, "Request changes");
    await goHome(user);
    await held.refuse(refusal(409, "SEND_BACK_LIMIT_REACHED", "Three is the most."));

    const there = await line();
    expect(
      there.getByText("Compliance review on Kaveri Metro: Three is the most."),
    ).toBeInTheDocument();
    await user.click(there.getByRole("link", { name: "Open the review" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Three is the most.");
    expect(note()).toHaveValue("Look at R-12 again");
    expect(lines()).toBeNull();

    // It has been read, so it is told nowhere again.
    await goHome(user);
    await nothingLeft();
    expect(lines()).toBeNull();
    await user.click(screen.getByRole("link", { name: "To the review" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(note()).toHaveValue("");
  });

  it("has the line for as long as they leave it there", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    vi.useFakeTimers();
    await held.answer(decidedGate(PAT));
    await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
    vi.useRealTimers();
    expect((await line()).getByText(/^Compliance review approved/)).toBeInTheDocument();
  });

  it("does not wait longer than two seconds for the bid's name", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    getTender.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    await held.answer(decidedGate(PAT));
    await act(() => vi.advanceTimersByTimeAsync(1_900));
    expect(screen.queryByText(/^Compliance review approved/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    vi.useRealTimers();
    expect((await line()).getByText("Compliance review approved.")).toBeInTheDocument();
  });

  it("does not see a line again that they dismissed while it was checking", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    getGate.mockRejectedValue(noConnection());
    decideGate.mockRejectedValue(noConnection());
    vi.useFakeTimers();
    await held.refuse(noConnection());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    vi.useRealTimers();

    let found: (gate: GateResponse) => void = () => {};
    getGate.mockReturnValue(new Promise((resolve) => (found = resolve)));
    const there = await line();
    await user.click(there.getByRole("button", { name: "Check again" }));
    await user.click(there.getByRole("button", { name: "Dismiss" }));
    await act(async () => found(decidedGate(PAT)));
    await nothingLeft();
    expect(lines()).toBeNull();
  });

  it("can dismiss the line, and focus goes to the page", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    await held.answer(decidedGate(PAT));
    await user.click((await line()).getByRole("button", { name: "Dismiss" }));
    expect(lines()).toBeNull();
    await waitFor(() => expect(document.getElementById("content")).toHaveFocus());
  });

  it("finds it still being saved when they come back, and cannot press twice", async () => {
    const user = await open();
    const held = heldBack();
    await user.type(note(), "Fine.");
    await press(user, "Approve");
    await goHome(user);
    await user.click(screen.getByRole("link", { name: "To the review" }));

    expectBusy(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
    expect(note()).toHaveValue("Fine.");
    await press(user, "Approve");
    await held.answer(decidedGate(PAT, "approve", "Fine."));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledOnce();
    expect(lines()).toBeNull();
  });

  it("has a note that was never sent forgotten, as before", async () => {
    const user = await open();
    await user.type(note(), "Not sent");
    await goHome(user);
    await user.click(screen.getByRole("link", { name: "To the review" }));
    expect(note()).toHaveValue("");
  });

  it("can check again from the line", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    getGate.mockRejectedValue(noConnection());
    await held.refuse(refusal(500, "INTERNAL"));
    decideGate.mockRejectedValue(refusal(500, "INTERNAL"));

    const there = within(
      await screen.findByRole("region", { name: /^How your/ }, { timeout: 5000 }),
    );
    getGate.mockResolvedValue(decidedGate(PAT));
    await user.click(await there.findByRole("button", { name: "Check again" }));
    expect(await there.findByText(/^Compliance review approved/)).toBeInTheDocument();
    expect(there.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("is told without the bid's name when it cannot be read", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    getTender.mockRejectedValue(noConnection());
    await held.answer(decidedGate(PAT));
    expect((await line()).getByText("Compliance review approved.")).toBeInTheDocument();
  });

  it("is not told about another review by the panel they have open", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    const newer = openGate({ gate_id: "g-2" });
    act(() => putOnScreen(newer));
    await held.answer(decidedGate(PAT));

    expect((await line()).getByText(/^Compliance review approved/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("has a line for each of two, and each goes on its own", async () => {
    const user = await open();
    const first = heldBack();
    await press(user, "Approve");
    act(() => putOnScreen(openGate({ gate_id: "g-2" })));
    const second = heldBack();
    await press(user, "Reject");
    await goHome(user);
    await first.answer(decidedGate(PAT));
    await second.answer({ ...decidedGate(PAT, "reject"), gate_id: "g-2" });

    const there = await line();
    expect(await there.findByText(/rejected on Kaveri Metro/)).toBeInTheDocument();
    await user.click(there.getAllByRole("button", { name: "Dismiss" })[0]);
    expect(there.queryByText(/approved on Kaveri Metro/)).toBeNull();
    expect(there.getByText(/rejected on Kaveri Metro/)).toBeInTheDocument();
  });
});

describe("the organisation and the session", () => {
  const LIST = "Organisation you are working in";
  const switchTo = async (user: UserEvent, organizationId: string) => {
    await user.click(screen.getByRole("button", { name: "PP, account: Pat Person" }));
    await user.selectOptions(screen.getByRole("combobox", { name: LIST }), organizationId);
    expect(await screen.findByText(`showing ${organizationId}`)).toBeInTheDocument();
  };

  it("keeps a decision that is being saved when the person switches organisation", async () => {
    const user = await open();
    expect(await screen.findByText("showing org-1")).toBeInTheDocument();
    const held = heldBack();
    await press(user, "Approve");
    await switchTo(user, "org-2");
    expect(screen.getByText("home")).toBeInTheDocument();
    await held.answer(decidedGate(PAT));
    expect((await line()).getByText(/^Compliance review approved/)).toBeInTheDocument();
  });

  it("keeps the line through a switch, and its link opens the review in its own", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    onServer = decidedGate(PAT);
    await held.answer(onServer);
    await line();
    await switchTo(user, "org-2");

    await user.click((await line()).getByRole("link", { name: "Open the review" }));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(await screen.findByText("showing org-1")).toBeInTheDocument();
    expect(lines()).toBeNull();
  });

  const signOut = async (user: UserEvent) => {
    await user.click(screen.getByRole("button", { name: "PP, account: Pat Person" }));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
  };
  const signIn = async (user: UserEvent, who: typeof BO) => {
    vi.mocked(apiClient.me).mockResolvedValue(who);
    apiClient.startSession(accessTokenOf(who.user.id));
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    const account = new RegExp(`account: ${who.user.display_name}$`);
    expect(await screen.findByRole("button", { name: account })).toBeInTheDocument();
  };
  // The answer, and then longer than any wait there is. The clock is taken over
  // first, because the waits start with the answer.
  const waitOutAfter = async (answer: () => Promise<void>) => {
    vi.useFakeTimers();
    await answer();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    vi.useRealTimers();
    await nothingLeft();
  };
  const SENT = `decide as ${ME}`;
  const lost = () => {
    ask("decide");
    return Promise.reject(noConnection());
  };

  it.each([
    ["it is saved", null],
    ["it is refused", refusal(409, "SEND_BACK_LIMIT_REACHED")],
    ["its answer is lost", noConnection()],
  ])("leaves nothing for whoever signs in next, and sends nothing as them: %s", async (_, err) => {
    const user = await open();
    const told = heldBack();
    await press(user, "Approve");
    act(() => putOnScreen(openGate({ gate_id: "g-2" })));
    const saving = heldBack();
    decideGate.mockImplementation(lost);
    await press(user, "Reject");
    await goHome(user);
    await told.answer(decidedGate(PAT));
    expect((await line()).getByText(/^Compliance review approved/)).toBeInTheDocument();

    await signOut(user);
    await screen.findByRole("button", { name: "Sign in" });
    expect(lines()).toBeNull();
    await signIn(user, BO);

    const rejected = { ...decidedGate(PAT, "reject"), gate_id: "g-2" };
    await waitOutAfter(() => (err ? saving.refuse(err) : saving.answer(rejected)));
    expect(asked).toEqual([SENT, SENT]);
    expect(lines()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("goes on with nothing after a sign-out, though the same person signs in again", async () => {
    const user = await open();
    const held = heldBack();
    decideGate.mockImplementation(lost);
    await press(user, "Approve");
    await goHome(user);
    await signOut(user);
    await signIn(user, TWO);
    await waitOutAfter(() => held.refuse(noConnection()));
    expect(asked).toEqual([SENT]);
    expect(lines()).toBeNull();
  });

  it("sends and tells nothing while the person is signing out", async () => {
    const user = await open();
    const held = heldBack();
    decideGate.mockImplementation(lost);
    await press(user, "Approve");
    await goHome(user);
    // The token goes first, and the shell stays until the API has answered.
    let signedOut: () => void = () => {};
    vi.mocked(apiClient.logout).mockImplementation(() => {
      apiClient.clearTokens();
      return new Promise((resolve) => (signedOut = resolve));
    });
    await signOut(user);
    getTender.mockClear();
    await held.answer(decidedGate(PAT));
    await nothingLeft();
    expect(lines()).toBeNull();
    expect(getTender).not.toHaveBeenCalled();

    await user.click(screen.getByRole("link", { name: "To the review" }));
    await press(user, "Approve");
    await nothingLeft();
    expect(asked).toEqual([SENT]);
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    await act(async () => signedOut());
  });

  it("sends nothing on a press while the token is not that of the person on the screen", async () => {
    await open();
    apiClient.startSession(accessTokenOf(BO.user.id));
    const approve = screen.getByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    // Not even for a moment does it look as if it were being sent.
    expectFree(approve);
    await nothingLeft();
    expect(decideGate).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
    expectFree(approve);
  });

  const isBo = () => screen.queryByRole("button", { name: /account: Bo Other$/ }) !== null;
  // Coming back to the window after a minute reads who is signed in. The client
  // no longer lets that be somebody else (auth/someoneElse.test.tsx); made to
  // here, it changes the person with no login page between, which is the hardest
  // case for what the store keeps.
  const turnsOutToBeBo = async () => {
    vi.mocked(apiClient.me).mockResolvedValue(BO);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    act(() => void window.dispatchEvent(new Event("focus")));
    clock.mockRestore();
    await waitFor(() => expect(isBo()).toBe(true));
    await nothingLeft();
  };

  it("does not hand one person's note to the panel that takes the place of theirs", async () => {
    const user = await open();
    await user.type(note(), "Half a no");
    await turnsOutToBeBo();
    act(() => putOnScreen(decidedGate(ASHA)));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(screen.queryByText(/while you were writing/)).toBeNull();
    expect(screen.queryByText("Half a no")).toBeNull();
  });

  it("forgets one person's line when the tab turns out to be another's", async () => {
    const user = await open();
    const held = heldBack();
    await press(user, "Approve");
    await goHome(user);
    await held.answer(decidedGate(PAT));
    expect((await line()).getByText(/^Compliance review approved/)).toBeInTheDocument();

    // Not even for a moment: every change of the page is looked at.
    let shownToBo = false;
    const watch = new MutationObserver(() => {
      shownToBo ||= isBo() && lines() !== null;
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });

    await turnsOutToBeBo();
    watch.disconnect();
    expect(shownToBo).toBe(false);
    expect(lines()).toBeNull();
  });

  it("checks again as the person who decided, or not at all", async () => {
    const user = await open();
    const held = heldBack();
    decideGate.mockImplementation(lost);
    getGate.mockImplementation(async () => {
      ask("read");
      throw noConnection();
    });
    await press(user, "Approve");
    await goHome(user);
    vi.useFakeTimers();
    await held.refuse(noConnection());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    vi.useRealTimers();
    const again = (await line()).getByRole("button", { name: "Check again" });
    const before = [SENT, SENT, SENT, `read as ${ME}`];
    expect(asked).toEqual(before);

    // The token is another person's before the page knows it.
    apiClient.startSession(accessTokenOf(BO.user.id));
    await user.click(again);
    await nothingLeft();
    expect(asked).toEqual(before);
    expect(lines()).toBeNull();
  });
});
