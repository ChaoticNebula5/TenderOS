import { useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { GateResponse } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { accessTokenOf, person } from "../auth/testPeople";
import { GateDecisions } from "./GateDecisions";
import { GateOutcome } from "./GateOutcome";
import { GateReviewBar } from "./GateReviewBar";
import { latestGate } from "./latestGate";
import { ME, decidedGate, decider, noConnection, openGate, refusal } from "./testGates";

// The review's bar joined to the decision, and what takes its place once the
// review is decided: a page that stays draws the one and then the other. The
// store is the shell's own.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, decideGate: vi.fn(), getGate: vi.fn() };
});
const decideGate = vi.mocked(apiClient.decideGate);
const getGate = vi.mocked(apiClient.getGate);

const PAT = decider(ME, "Pat Person");
const ASHA = decider("u-asha", "Asha Rao");
const OPEN = openGate({ can_decide: true, deciders: [PAT, ASHA] });
const onRefused = vi.fn();
const beforeFinish = vi.fn<() => Promise<string | null>>();
const onAsk = vi.fn();
let put: (gate: GateResponse) => void;

function Page() {
  const [gate, setGate] = useState(OPEN);
  put = setGate;
  return gate.status === "pending" ? (
    <GateReviewBar
      beforeFinish={beforeFinish}
      onAsk={onAsk}
      gate={gate}
      review="requirements review"
      finish={{ consequence: "Then compliance." }}
      sendBack={{ question: "Send it back?", consequence: "It is read again." }}
      onDecided={setGate}
      onRefused={onRefused}
    >
      Two are left.
    </GateReviewBar>
  ) : (
    <main>
      <GateOutcome gate={gate}>
        <p>What happens now.</p>
      </GateOutcome>
    </main>
  );
}

beforeEach(() => {
  beforeFinish.mockResolvedValue(null);
  vi.useFakeTimers({ toFake: ["performance"] });
  apiClient.startSession(accessTokenOf(ME));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  render(
    <AuthContext.Provider
      value={{
        meResponse: person({ id: ME, display_name: "Pat Person" }),
        organizationId: "org-1",
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <GateDecisions>
        <MemoryRouter>
          <Page />
        </MemoryRouter>
      </GateDecisions>
    </AuthContext.Provider>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

// After the half second in which a question that has just opened takes no press.
const press = (name: string) => {
  act(() => void vi.advanceTimersByTime(600));
  return userEvent.click(screen.getByRole("button", { name }));
};
async function sendBack(note: string) {
  await press("Send back");
  await userEvent.type(screen.getByLabelText("What to look at again"), note);
  await press("Send back");
}

describe("the bar and what comes after it", () => {
  // They know that they did it, so only what happens now is said.
  it("finishes, with nothing late to say", async () => {
    decideGate.mockResolvedValue(decidedGate(PAT));
    await press("Finish review");
    await press("Finish and move on");
    expect(await screen.findByText("What happens now.")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent(/^What happens now\.$/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The bar has gone, and what was behind it is under the hand.
  it("as it goes, the page takes no press for half a second", async () => {
    const onPage = vi.fn();
    document.addEventListener("click", onPage);
    decideGate.mockResolvedValue(decidedGate(PAT));
    await press("Finish review");
    await press("Finish and move on");
    const page = await screen.findByText("What happens now.");
    onPage.mockClear();
    await userEvent.click(page);
    expect(onPage).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(600));
    await userEvent.click(page);
    expect(onPage).toHaveBeenCalledOnce();
    document.removeEventListener("click", onPage);
  });

  it("somebody else was first: why it did not count, and the note that was not sent", async () => {
    decideGate.mockRejectedValue(refusal(409, "GATE_ALREADY_DECIDED"));
    getGate.mockResolvedValue(decidedGate(ASHA));
    await sendBack("Look at page 40.");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Asha Rao had already approved this review.*Your decision was not saved\./,
    );
    expect(screen.getByRole("main")).toHaveTextContent("Your note was not sent: Look at page 40.");
  });

  it("somebody else was first while a note was being written", async () => {
    await press("Send back");
    await userEvent.type(screen.getByLabelText("What to look at again"), "Look at page 40.");
    act(() => put(decidedGate(ASHA)));
    expect(screen.getByRole("alert")).toHaveTextContent(
      /^Asha Rao approved this review while you were writing/,
    );
    expect(screen.getByRole("main")).toHaveTextContent("Your note was not sent: Look at page 40.");
    expect(decideGate).not.toHaveBeenCalled();
  });

  it("a note that was sent is shown once, as the note, and not as unsent", async () => {
    decideGate.mockResolvedValue(decidedGate(PAT, "request_changes", "Look at page 40."));
    await sendBack("Look at page 40.");
    await screen.findByText("What happens now.");
    expect(screen.getAllByText(/Look at page 40\./)).toHaveLength(1);
    expect(screen.getByRole("main")).not.toHaveTextContent("not sent");
  });

  it("refused by the role: the buttons go, and why and the note stay", async () => {
    decideGate.mockRejectedValue(refusal(403, "FORBIDDEN"));
    getGate.mockResolvedValue({ ...OPEN, can_decide: false, deciders: [ASHA] });
    await sendBack("Look at page 40.");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Your role cannot decide this review\. Asha Rao/,
    );
    const bar = screen.getByRole("region", { name: "Finish the review" });
    expect(bar).toHaveTextContent("Your note was not sent: Look at page 40.");
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(onRefused).toHaveBeenCalledOnce();
  });

  it("nobody can say whether it was saved: the question stays, with Check again", async () => {
    decideGate.mockRejectedValue(noConnection());
    getGate.mockRejectedValue(noConnection());
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await press("Finish review");
    await press("Finish and move on");
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(screen.getByRole("alert")).toHaveTextContent(
      /it is not known whether your decision was saved/,
    );
    getGate.mockResolvedValue(decidedGate(PAT));
    await press("Check again");
    expect(await screen.findByText("What happens now.")).toBeInTheDocument();
  });
});

// "Confirm the 34 met ones too": it is done first, and what stops it stops the
// finishing.
describe("what comes before the finishing", () => {
  it("is waited for, and says Finishing meanwhile", async () => {
    let done: (words: string | null) => void = () => {};
    beforeFinish.mockReturnValueOnce(new Promise((resolve) => void (done = resolve)));
    decideGate.mockResolvedValue(decidedGate(PAT));
    await press("Finish review");
    await press("Finish and move on");
    expect(screen.getByRole("button", { name: "Finishing..." })).toHaveFocus();
    await press("Finishing...");
    expect(beforeFinish).toHaveBeenCalledOnce();
    expect(decideGate).not.toHaveBeenCalled();
    await act(async () => done(null));
    expect(await screen.findByText("What happens now.")).toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledOnce();
  });

  it("that stops it: nothing is finished, why is said, and one more press goes on", async () => {
    beforeFinish.mockResolvedValueOnce("33 are confirmed. The review is not finished yet.");
    decideGate.mockResolvedValue(decidedGate(PAT));
    await press("Finish review");
    await press("Finish and move on");
    expect(screen.getByRole("alert")).toHaveTextContent("The review is not finished yet.");
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish and move on" })).toHaveFocus();
    expect(decideGate).not.toHaveBeenCalled();
    await press("Finish and move on");
    expect(await screen.findByText("What happens now.")).toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledOnce();
  });

  it("what stopped it is not said again under a question that was opened anew", async () => {
    beforeFinish.mockResolvedValueOnce("The review is not finished yet.");
    await press("Finish review");
    await press("Finish and move on");
    await press("Not yet");
    await press("Finish review");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onAsk.mock.calls).toEqual([["approve"], ["approve"]]);
  });

  it("is for the finishing alone", async () => {
    decideGate.mockResolvedValue(decidedGate(PAT, "request_changes", "Again."));
    await sendBack("Again.");
    await screen.findByText("What happens now.");
    expect(beforeFinish).not.toHaveBeenCalled();
  });

  it("somebody else decides the review meanwhile: nothing is sent", async () => {
    let done: (words: string | null) => void = () => {};
    beforeFinish.mockReturnValueOnce(new Promise((resolve) => void (done = resolve)));
    await press("Finish review");
    await press("Finish and move on");
    act(() => put(decidedGate(ASHA)));
    await act(async () => done(null));
    expect(decideGate).not.toHaveBeenCalled();
  });
});

describe("the latest review of a kind", () => {
  it("is the one sent back most often, wherever it stands in the list", () => {
    const first = openGate({ gate_id: "a" });
    const again = openGate({ gate_id: "b", send_back_number: 1 });
    expect(latestGate([again, first], "compliance_review")?.gate_id).toBe("b");
    expect(latestGate([first, again], "compliance_review")?.gate_id).toBe("b");
    expect(latestGate([first], "requirement_review")).toBeNull();
  });
});
