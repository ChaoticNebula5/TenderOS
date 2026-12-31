import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import {
  VIKRAM,
  answered,
  confirmed,
  decidedCompliance,
  met,
  openCompliance,
  reworded,
  signOffBackToCompliance,
} from "../compliance/testCompliance";
import {
  acts,
  answers,
  approve,
  confirmMany,
  list,
  patch,
  put,
  serve,
  show,
  startCompliance,
} from "../compliance/testPage";
import { run } from "../home/testBids";
import {
  bar,
  button,
  comeBack,
  endPage,
  inRow,
  lead,
  noButton,
  openCodes,
  press,
  pressAtOnce,
  said,
  served,
  settle,
  stateOf,
  title,
  type,
  wait,
} from "../requirements/testPage";

// Two things that are done to more than one answer on the Compliance page: a yes to
// all the met ones, and the review's own bar. What is done to one answer is
// ComplianceActs.test.tsx's.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listGates: vi.fn(),
    listRequirements: vi.fn(),
    getRequirement: vi.fn(),
    patchRequirement: vi.fn(),
    verifyRequirement: vi.fn(),
    checkCompliance: vi.fn(),
    listCompliance: vi.fn(),
    getCompliance: vi.fn(),
    getComplianceTrace: vi.fn(),
    approveCompliance: vi.fn(),
    patchCompliance: vi.fn(),
    takeTenderosAnswer: vi.fn(),
    confirmCompliance: vi.fn(),
    listDocuments: vi.fn(),
    listActiveOperations: vi.fn(),
    getOperation: vi.fn(),
    listRolePermissions: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
    decideGate: vi.fn(),
    getGate: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

beforeEach(() => {
  startCompliance();
  vi.stubGlobal("scrollTo", () => {});
  said.length = 0;
});
afterEach(endPage);

const NOTHING = { approve: 0, take: 0, change: 0, many: 0, check: 0 };
const focused = () => document.activeElement;
const refused = (status: number, code?: string) => new ApiError(status, { error: { code } });
const metHeading = () => screen.getByRole("heading", { level: 2, name: /met/ });
const question = (name: string | RegExp) => screen.queryByRole("group", { name });
const under = () => document.querySelector(".confirm-all")?.textContent ?? null;
// The next one of these answers only when it is told to.
function held<T>() {
  let go: (value: T) => void = () => {};
  let fail: (why: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    go = resolve;
    fail = reject;
  });
  return { promise, go, fail };
}

describe("a yes to all the met ones", () => {
  it("asks first, and sends what the person saw with the time of each", async () => {
    serve(...met(3), answered("SEC-001", "non_compliant"));
    await show();
    const seen = answers.entries
      .filter(({ status }) => status === "fully_compliant")
      .map(({ id, updated_at }) => ({ id, updated_at }));
    await press("Confirm all three");
    expect(acts()).toEqual(NOTHING);
    expect(question("Confirm all three as met?")).toHaveTextContent(
      "Your name goes on each one. You can still change any of them later.",
    );
    expect(focused()).toBe(button("Not yet"));
    expect(noButton("Confirm all three")).not.toBeNull();

    await press("Confirm all three");
    expect(api.confirmCompliance.mock.calls).toEqual([["b1", seen]]);
    expect(acts()).toEqual({ ...NOTHING, many: 1 });
    expect(question(/as met/)).toBeNull();
    expect(noButton(/^Confirm (all|the other|both)/)).toBeNull();
    expect(focused()).toBe(metHeading());
    expect(said).toEqual(["Three are confirmed."]);
    expect(document.querySelector(".requirement-list")).toHaveTextContent(
      "You confirmed all of these.",
    );
    // What came back is shown: nothing is read again.
    expect(api.listCompliance).toHaveBeenCalledOnce();
    // The row that needs a person stays open.
    expect(openCodes()).toEqual(["SEC-001"]);
  });

  it("is left again, by the button and by Escape, and nothing is sent", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    await press("Not yet");
    expect(focused()).toBe(button("Confirm all three"));
    await press("Confirm all three");
    await act(async () => void fireEvent.keyDown(focused()!, { key: "Escape" }));
    expect(question(/as met/)).toBeNull();
    expect(focused()).toBe(button("Confirm all three"));
    expect(acts()).toEqual(NOTHING);
  });

  it("the second press of a double click is no yes, and one on the yes is sent once", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    await pressAtOnce("Confirm all three");
    expect(acts()).toEqual(NOTHING);
    const one = held<Awaited<ReturnType<typeof api.confirmCompliance>>>();
    api.confirmCompliance.mockReturnValueOnce(one.promise);
    await press("Confirm all three");
    const sending = button("Confirming 3...");
    await pressAtOnce(sending);
    expect(acts().many).toBe(1);
    expect(button("Not yet")).toBeDisabled();
    // The rows can be read meanwhile, and no other answer is changed.
    await press(/TECH-002/);
    expect(openCodes()).toEqual(["TECH-002"]);
    expect(inRow("TECH-002").getByRole("button", { name: "Confirm it is met" })).toBeDisabled();
    await act(async () => one.go(confirmMany(api.confirmCompliance.mock.calls[0][1])));
    await settle();
    // The list is another height now, under the same hand.
    expect(question(/as met/)).toBeNull();
    expect(acts().many).toBe(1);
  });

  it("names those left out and why, and the rows say what is so", async () => {
    serve(...met(4), answered("SEC-001", "non_compliant"));
    await show();
    await press("Confirm all four");
    // While the question is open a colleague changes one, and words of another change.
    patch("a-TECH-002", { status: "non_compliant", reasoning_summary: "No." }, VIKRAM);
    put(reworded(answered("TECH-003")));
    answers.entries = answers.entries.map((each) =>
      each.id === "a-TECH-003" ? { ...each, updated_at: "2026-12-21T04:00:01.000001Z" } : each,
    );
    await press("Confirm all four");
    const words =
      "Two are confirmed. TECH-002 and TECH-003 were checked again or changed while you were looking.";
    expect(under()).toBe(words);
    // It is what came of the press, and no failure.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(said).toEqual([words]);
    expect(focused()).toBe(metHeading());
    expect(api.listCompliance).toHaveBeenCalledTimes(2);
    expect(stateOf("TECH-002")).toBe("Not met");
    expect(stateOf("TECH-003")).toBe("Look again");
    // Nothing is sent again by itself, and the words go as something else is done.
    await wait(60_000);
    expect(acts().many).toBe(1);
    await press(/TECH-001/);
    expect(under()).toBe(words);
    await press("Change the answer");
    await press(/SEC-001/);
    await press("Confirm it is not met");
    expect(under()).toBeNull();
  });

  it("one that a colleague has confirmed meanwhile is no failure", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    approve("a-TECH-001", VIKRAM);
    await press("Confirm all three");
    expect(under()).toBeNull();
    expect(said).toEqual(["Three are confirmed."]);
  });

  it("a read can only take some out of the question, and never adds one", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    approve("a-TECH-001", VIKRAM);
    put(answered("EXP-001"));
    served.all = [...served.all, answered("EXP-001").one];
    await wait(10_000);
    await comeBack();
    expect(question("Confirm the other two as met?")).not.toBeNull();
    await press("Confirm the other two");
    expect(api.confirmCompliance.mock.calls[0][1].map(({ id }) => id)).toEqual([
      "a-TECH-002",
      "a-TECH-003",
    ]);
  });

  it("the question goes when a colleague has confirmed the last of them", async () => {
    serve(...met(2));
    await show();
    await press("Confirm both");
    approve("a-TECH-001", VIKRAM);
    approve("a-TECH-002", VIKRAM);
    await wait(10_000);
    await comeBack();
    expect(question(/as met/)).toBeNull();
    expect(acts()).toEqual(NOTHING);
  });

  it("is not there with fewer than two", async () => {
    serve(...met(1), confirmed(answered("EXP-001")));
    await show();
    expect(noButton(/^Confirm the/)).toBeNull();
  });

  it("is not there while something is looked for", async () => {
    serve(...met(70));
    await show();
    expect(noButton("Confirm all 70")).not.toBeNull();
    await type("Find a requirement", "TECH-00");
    expect(noButton(/^Confirm all/)).toBeNull();
  });

  it("counts those a chip has taken off the page too", async () => {
    serve(...met(3), confirmed(answered("EXP-001")), answered("SEC-001", "non_compliant"));
    await show();
    await press(/^Met/);
    expect(noButton("Confirm the other three")).not.toBeNull();
    await press(/^Need you/);
    expect(noButton(/^Confirm the other/)).toBeNull();
  });
});

describe("when nobody says whether all the met ones were saved", () => {
  const gone = () => new TypeError("Failed to fetch");

  it("reads the list, and shows them as done when it arrived", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    api.confirmCompliance.mockImplementationOnce(async (_bid, items) => {
      confirmMany(items);
      throw gone();
    });
    await press("Confirm all three");
    expect(acts().many).toBe(1);
    expect(under()).toBeNull();
    expect(said).toEqual(["Three are confirmed."]);
  });

  it("says that none is confirmed when it did not, and the button is there again", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    api.confirmCompliance.mockRejectedValueOnce(gone());
    await press("Confirm all three");
    expect(under()).toBe(
      "TenderOS did not answer, and none of them is confirmed. Try again.Confirm all three",
    );
    // An alert is read out as it appears, so the page does not say it once more.
    expect(screen.getByRole("alert")).toHaveTextContent("none of them is confirmed");
    expect(said).toEqual([]);
    expect(acts().many).toBe(1);
  });

  it("says that it is not known when the list cannot be read, and looks again on a press", async () => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    api.confirmCompliance.mockImplementationOnce(async (_bid, items) => {
      confirmMany(items);
      throw gone();
    });
    api.listCompliance.mockRejectedValueOnce(gone());
    await press("Confirm all three");
    expect(under()).toMatch(/^It is not known whether they were saved\./);
    await press("Check again");
    expect(acts().many).toBe(1);
    expect(under()).toBeNull();
    expect(document.querySelector(".requirement-list")).toHaveTextContent(
      "You confirmed all of these.",
    );
  });

  it.each([
    [403, "Your role cannot answer these any more."],
    [429, "TenderOS is busy. Try again in a minute. Nothing was saved."],
    [500, "TenderOS could not save them. Try again."],
  ])("a refusal of %i is said in words", async (status, words) => {
    serve(...met(3));
    await show();
    await press("Confirm all three");
    api.confirmCompliance.mockRejectedValueOnce(refused(status));
    await press("Confirm all three");
    expect(under()).toContain(words);
  });
});

describe("the review's bar", () => {
  const decide = (updated: ReturnType<typeof decidedCompliance>) =>
    api.decideGate.mockImplementation(async () => {
      served.gates = [updated];
      served.bid = { ...served.bid, run: run({ status: "running", step: "running_specialists" }) };
      return updated;
    });
  const finish = async () => {
    await press("Finish review");
    return question("Finish the compliance review?")!;
  };
  const box = () => screen.queryByRole("checkbox");
  // A box is pressed with the mouse or the space bar: jsdom does the rest.
  const tick = async () => {
    await wait(600);
    await act(async () => void fireEvent.click(box()!));
    await settle();
  };

  it("finishes with answers that still need somebody, and says so first", async () => {
    decide(decidedCompliance());
    await show();
    expect(bar()).toHaveTextContent("One still needs you. You or Vikram Menon can finish");
    const asked = await finish();
    expect(asked).toHaveTextContent(
      "One still needs you. It stays as it is. One answer still blocks the sign-off. You can change an answer later. The team is next.",
    );
    // They say yes to a number, so the reviews and both lists are read once more.
    expect(api.listCompliance).toHaveBeenCalledTimes(2);
    expect(api.listRequirements).toHaveBeenCalledTimes(2);
    await press("Finish and move on");
    expect(api.decideGate).toHaveBeenCalledExactlyOnceWith(
      "g-compliance",
      { decision: "approve", notes: null, waive: false },
      expect.any(String),
    );
    expect(acts()).toEqual(NOTHING);
    expect(title()).toHaveTextContent("The compliance review is finished.");
    expect(focused()).toBe(title());
    expect(bar()).toBeNull();
    // They can still be answered, and the page says so.
    expect(lead()).toContain("One still needs a person. One blocks the sign-off.");
    expect(lead()).toContain("You can still change it here");
    expect(inRow("SEC-001").getByRole("button", { name: "Confirm it is not met" })).toBeEnabled();
  });

  it("counts what was read as the question opened", async () => {
    await show();
    put(answered("TECH-001", "evidence_unavailable"));
    expect(await finish()).toHaveTextContent("Two still need you. They stay as they are.");
    expect(bar()).not.toHaveTextContent("One still needs you.");
  });

  it("has a box from two met ones on, which nobody has ticked for them", async () => {
    serve(...met(1), answered("SEC-001", "non_compliant"));
    await show();
    await finish();
    expect(box()).toBeNull();
    endPage();

    startCompliance();
    decide(decidedCompliance());
    await show();
    await finish();
    expect(box()).toHaveAccessibleName("Confirm the two met ones too. Nobody has yet.");
    expect(box()).not.toBeChecked();
    await press("Finish and move on");
    expect(acts()).toEqual(NOTHING);
    expect(api.decideGate).toHaveBeenCalledOnce();
  });

  it("with the box ticked confirms them first, and then finishes", async () => {
    decide(decidedCompliance());
    await show();
    await finish();
    await tick();
    expect(box()).toBeChecked();
    await press("Finish and move on");
    expect(api.confirmCompliance.mock.calls[0][1].map(({ id }) => id)).toEqual([
      "a-TECH-001",
      "a-TECH-002",
    ]);
    expect(api.decideGate).toHaveBeenCalledOnce();
    expect(api.confirmCompliance.mock.invocationCallOrder[0]).toBeLessThan(
      api.decideGate.mock.invocationCallOrder[0],
    );
    expect(title()).toHaveTextContent("The compliance review is finished.");
  });

  it("a read can only take some out of the box, and never adds one", async () => {
    serve(...met(3));
    decide(decidedCompliance());
    await show();
    await finish();
    approve("a-TECH-001", VIKRAM);
    put(answered("EXP-001"));
    served.all = [...served.all, answered("EXP-001").one];
    await wait(10_000);
    await comeBack();
    expect(box()).toHaveAccessibleName("Confirm the other two met ones too. Nobody has yet.");
    await tick();
    await press("Finish and move on");
    expect(api.confirmCompliance.mock.calls[0][1].map(({ id }) => id)).toEqual([
      "a-TECH-002",
      "a-TECH-003",
    ]);
  });

  it("one left out: nothing is finished, it says which and why, and one more press finishes", async () => {
    decide(decidedCompliance());
    await show();
    await finish();
    await tick();
    patch("a-TECH-002", { status: "partially_compliant", reasoning_summary: "Only one." }, VIKRAM);
    await press("Finish and move on");
    expect(api.decideGate).not.toHaveBeenCalled();
    expect(question("Finish the compliance review?")).toHaveTextContent(
      "One is confirmed. TECH-002 was checked again or changed while you were looking. The review is not finished yet.",
    );
    expect(box()).toBeNull();
    expect(focused()).toBe(button("Finish and move on"));
    await press("Finish and move on");
    expect(acts().many).toBe(1);
    expect(api.decideGate).toHaveBeenCalledOnce();
    expect(title()).toHaveTextContent("The compliance review is finished.");
  });

  it("nobody says whether they were saved: nothing is finished, and nothing is sent twice", async () => {
    decide(decidedCompliance());
    await show();
    await finish();
    await tick();
    api.confirmCompliance.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await press("Finish and move on");
    expect(api.decideGate).not.toHaveBeenCalled();
    expect(acts().many).toBe(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "TenderOS did not answer, and none of them is confirmed. Try again. The review is not finished yet.",
    );
    // The box is there again, and nobody has ticked it.
    expect(box()).not.toBeChecked();
  });

  it("while another answer is being saved the box's part does not go beside it", async () => {
    decide(decidedCompliance());
    await show();
    const one = held<Awaited<ReturnType<typeof api.approveCompliance>>>();
    api.approveCompliance.mockReturnValueOnce(one.promise);
    await press("Confirm it is not met");
    await finish();
    await tick();
    await press("Finish and move on");
    expect(acts().many).toBe(0);
    expect(api.decideGate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Another change is still being saved. The review is not finished yet.",
    );
    await act(async () => one.go(approve("a-SEC-001")));
    await settle();
  });

  it("the question in the list goes as the review's own asks for the same", async () => {
    await show();
    await press("Confirm both");
    await finish();
    expect(question(/as met/)).toBeNull();
    expect(box()).not.toBeNull();
  });

  it("names what was written and is not saved", async () => {
    await show();
    await press("Change the answer");
    await press(screen.getByRole("radio", { name: /^Partly met/ }));
    await type("Why?", "We have half of it.");
    expect(await finish()).toHaveTextContent("What you wrote for SEC-001 is not saved.");
  });

  it("sends it back with a note, and says what stays", async () => {
    decide(decidedCompliance("request_changes", { notes: "Look at the new certificate." }));
    await show();
    await press("Send back");
    expect(question("Send it back for another check?")).toHaveTextContent(
      "TenderOS checks all three again with your note. An answer somebody changed stays.",
    );
    await type("What to look at again", "Look at the new certificate.");
    await press("Send back");
    expect(api.decideGate.mock.calls[0][1]).toMatchObject({
      decision: "request_changes",
      notes: "Look at the new certificate.",
    });
    expect(title()).toHaveTextContent("TenderOS is checking all three again.");
    expect(document.querySelector(".outcome__note")).toHaveTextContent(
      "Look at the new certificate.",
    );
    // Every answer is about to be written again.
    expect(list()).toEqual([]);
  });

  it("does not promise the team when the sign-off asked for compliance alone", async () => {
    const back = signOffBackToCompliance();
    const again = {
      gate_id: "g-compliance-2",
      send_back_number: 1,
      reopened_from_gate_id: back.gate_id,
      requested_at: "2026-12-21T06:06:00Z",
    };
    served.gates = [decidedCompliance(), back, openCompliance(again)];
    await show();
    const asked = await finish();
    expect(asked).toHaveTextContent("TenderOS carries on with the bid.");
    expect(asked).not.toHaveTextContent("The team is next.");
  });

  it("is over when a colleague has finished it while its question was open", async () => {
    await show();
    await finish();
    served.gates = [decidedCompliance("approve", { by: VIKRAM } as never)];
    await wait(10_000);
    await comeBack();
    expect(bar()).toBeNull();
    expect(title()).toHaveTextContent("The compliance review is finished.");
    expect(api.decideGate).not.toHaveBeenCalled();
  });

  it("only says who can finish it to somebody who may not", async () => {
    served.gates = [openCompliance({ can_decide: false })];
    await show({ role: "proposal_writer", name: "Dev Shah", id: "u-dev" });
    expect(bar()).toHaveTextContent("One still needs a person. Waiting on");
    expect(noButton("Finish review")).toBeNull();
    expect(noButton(/^Confirm/)).toBeNull();
    expect(noButton("Change the answer")).toBeNull();
    expect(noButton(/^Check it/)).toBeNull();
  });
});
