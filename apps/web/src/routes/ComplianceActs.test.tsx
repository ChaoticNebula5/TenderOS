import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import {
  VIKRAM,
  answered,
  changed,
  confirmed,
  met,
  openedAgain,
  proof,
  reworded,
  unchecked,
  withoutProof,
} from "../compliance/testCompliance";
import type { Pair } from "../compliance/testCompliance";
import {
  acts,
  answers,
  approve,
  checkIs,
  checkedAgain,
  list,
  patch,
  serve,
  show,
  startCompliance,
} from "../compliance/testPage";
import {
  actsOf,
  bar,
  button,
  comeBack,
  endPage,
  inRow,
  lead,
  noButton,
  openCodes,
  operationsMoved,
  press,
  pressAtOnce,
  row,
  rowItem,
  said,
  served,
  settle,
  stateOf,
  title,
  type,
  wait,
} from "../requirements/testPage";

// What a person does to one answer on the Compliance page, in front of an api that
// takes each act as the real one does (compliance/testPage.tsx): what is sent and how
// often, which row is open afterwards, where focus is, and what is read out. All the
// met ones at once and the review's bar are ComplianceReview.test.tsx's.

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

const NONE = { approve: 0, take: 0, change: 0, many: 0, check: 0 };
const focused = () => document.activeElement;
// After the half second in which a form that has just opened takes no press.
const pick = (name: string) => press(screen.getByRole("radio", { name }));
const refused = (status: number, code?: string) => new ApiError(status, { error: { code } });
const entry = (code: string) => answers.entries.find(({ id }) => id === `a-${code}`)!;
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

const THREE = () => [
  answered("ELIG-001", "non_compliant"),
  answered("ELIG-002", "partially_compliant"),
  answered("ELIG-003", "evidence_unavailable"),
  ...met(3),
];

describe("a yes to an answer", () => {
  it("is one request with the answer's own time, and the next that needs a person opens", async () => {
    serve(...THREE());
    await show();
    const shown = entry("ELIG-001").updated_at;
    // What blocks stands over what does not, so this one comes after it.
    expect(openCodes()).toEqual(["ELIG-001"]);
    vi.clearAllMocks();
    startCounting();
    await press("Confirm it is not met");
    expect(api.approveCompliance.mock.calls).toEqual([["a-ELIG-001", shown]]);
    expect(acts()).toEqual({ ...NONE, approve: 1 });
    expect(openCodes()).toEqual(["ELIG-003"]);
    expect(focused()).toBe(row("ELIG-003"));
    expect(said).toEqual(["Confirmed. Two still need you."]);
    // One for the act, two for the row that opened, and nothing was read before it.
    expect(api.getCompliance).not.toHaveBeenCalled();
    expect(api.listCompliance).not.toHaveBeenCalled();
    expect(api.getRequirement).toHaveBeenCalledOnce();
    expect(api.getComplianceTrace).toHaveBeenCalledOnce();
  });

  it("the row stays where it was; only the headings, the counts and the bar change", async () => {
    serve(...THREE());
    await show();
    const before = list().map((each) => each.slice(1));
    await press("Confirm it is not met");
    expect(list().map((each) => each.slice(1))).toEqual(before);
    expect(title()).toHaveTextContent("Asha, two answers need you.");
    expect(bar()).toHaveTextContent("Two still need you.");
    expect(rowItem("ELIG-001")).toHaveTextContent("confirmed by you");
    expect(stateOf("ELIG-001")).toBe("Not met");
  });

  it("after the last one focus goes to the title, which says so", async () => {
    serve(answered("ELIG-001", "non_compliant"), ...met(1));
    await show();
    await press("Confirm it is not met");
    expect(said).toEqual(["Confirmed. Nothing is left to look at."]);
    expect(focused()).toBe(title());
    expect(title()).toHaveTextContent("Asha, you have been through all of them.");
  });

  it("of a met one opens the next met one that nobody has confirmed", async () => {
    serve(...met(1), confirmed(answered("TECH-002")), answered("TECH-003"));
    await show();
    await press("Confirm it is met");
    expect(openCodes()).toEqual(["TECH-003"]);
    expect(focused()).toBe(row("TECH-003"));
    await press("Confirm it is met");
    // The last of them: its own row, and not the title. Nothing asked for it.
    expect(focused()).toBe(row("TECH-003"));
    expect(actsOf("TECH-003")).toEqual(["Change the answer"]);
  });

  it("two presses before the page is drawn again are one, on the buttons and in the form", async () => {
    const twice = async (name: string) => {
      await wait(600);
      await act(async () => {
        fireEvent.click(button(name));
        fireEvent.click(button(name));
      });
      await settle();
    };
    serve(...THREE());
    await show();
    await twice("Confirm it is not met");
    expect(acts()).toEqual({ ...NONE, approve: 1 });
    await press("Change the answer");
    await pick("Not met");
    await type("Why?", "There is none.");
    await twice("Save the answer");
    expect(acts()).toEqual({ ...NONE, approve: 1, change: 1 });
  });

  it("the second press of a double click answers no other row", async () => {
    serve(...THREE());
    await show();
    await press("Confirm it is not met");
    // Another row is under the hand by now.
    await pressAtOnce("Confirm there is no proof");
    await pressAtOnce("Change the answer");
    expect(acts()).toEqual({ ...NONE, approve: 1 });
    expect(actsOf("ELIG-003")).toContain("Confirm there is no proof");
    await press("Confirm there is no proof");
    expect(acts().approve).toBe(2);
  });

  it("one change at a time: the pressed button says so, and the others wait", async () => {
    serve(...THREE());
    await show();
    const lost = held<never>();
    api.approveCompliance.mockReturnValueOnce(lost.promise);
    await press("Confirm it is not met");
    expect(button("Saving...")).toHaveAttribute("aria-disabled", "true");
    expect(button("Change the answer")).toBeDisabled();
    expect(button("Confirm all three")).toBeDisabled();
    // It takes no second press, and nor does another row.
    await press("Saving...");
    await press(row("ELIG-002"));
    expect(
      inRow("ELIG-002").getByRole("button", { name: "Confirm it is partly met" }),
    ).toBeDisabled();
    expect(acts().approve).toBe(1);
    lost.fail(refused(500));
    await settle();
    expect(
      inRow("ELIG-002").getByRole("button", { name: "Confirm it is partly met" }),
    ).toBeEnabled();
  });

  it("its proof ran out between the look and the press: the row says so and stays open", async () => {
    serve(...THREE());
    await show();
    await press(row("ELIG-002"));
    answers.proofs.set("a-ELIG-002", [[proof({ validity_status: "expired" })]]);
    await press("Confirm it is partly met");
    expect(stateOf("ELIG-002")).toBe("No valid proof");
    expect(openCodes()).toEqual(["ELIG-002"]);
    expect(focused()).toBe(row("ELIG-002"));
    expect(said).toEqual(["Confirmed. No proof that counts stands behind it. Two still need you."]);
  });

  it("does not take a person along who has gone on meanwhile", async () => {
    serve(...THREE());
    await show();
    const slow = held<ReturnType<typeof approve>>();
    api.approveCompliance.mockReturnValueOnce(slow.promise);
    await press("Confirm it is not met");
    await press(row("TECH-002"));
    slow.go(approve("a-ELIG-001"));
    await settle();
    expect(openCodes()).toEqual(["TECH-002"]);
    expect(focused()).toBe(row("TECH-002"));
    expect(said).toEqual(["Confirmed. Two still need you."]);
  });
});

// Every stand-in keeps answering; only what was asked so far is forgotten.
function startCounting() {
  startCompliance();
  answers.entries = [...answers.entries];
  serve(...THREE());
}

describe("another answer is there now", () => {
  it("a colleague's is shown, with who and what, and nothing is sent again", async () => {
    serve(...THREE());
    await show();
    patch("a-ELIG-001", { status: "fully_compliant", reasoning_summary: "We do." }, VIKRAM);
    await press("Confirm it is not met");
    expect(acts()).toEqual({ ...NONE, approve: 1 });
    const words = "Vikram Menon changed this to met just now.";
    expect(rowItem("ELIG-001")).toHaveTextContent(words);
    // Focus is on what happened, over the buttons that are there now.
    expect(focused()).toHaveTextContent(words);
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(rowItem("ELIG-001")).toHaveTextContent("changed by Vikram Menon");
    expect(actsOf("ELIG-001")).not.toContain("Confirm it is not met");
    // It goes with the next act.
    await press("Change the answer");
    expect(screen.queryByText(words)).toBeNull();
  });

  it("this person's own, from another window, is no failure", async () => {
    serve(...THREE());
    await show();
    approve("a-ELIG-001");
    await press("Confirm it is not met");
    expect(said).toEqual(["Confirmed. Two still need you."]);
    expect(openCodes()).toEqual(["ELIG-003"]);
    expect(acts().approve).toBe(1);
  });

  it("TenderOS checked it and says the same: they look once more, and can press again", async () => {
    serve(...THREE());
    await show();
    checkedAgain("a-ELIG-001", "non_compliant");
    await press("Confirm it is not met");
    expect(focused()).toHaveTextContent(
      "TenderOS checked this again and says the same. Read it once more before you decide.",
    );
    await press("Confirm it is not met");
    expect(acts().approve).toBe(2);
    expect(openCodes()).toEqual(["ELIG-003"]);
  });

  it("its words changed: the requirement is read too", async () => {
    serve(...THREE());
    await show();
    const { one, entry: now } = reworded(answered("ELIG-001", "non_compliant"), { by: VIKRAM });
    served.all = served.all.map((each) =>
      each.id === one.id ? { ...one, requirement_text: "The new words of it." } : each,
    );
    answers.entries = answers.entries.map((each) =>
      each.id === now!.id ? { ...now!, updated_at: "2026-12-21T04:00:00.111222Z" } : each,
    );
    await press("Confirm it is not met");
    expect(focused()).toHaveTextContent("The words of this requirement changed just now.");
    expect(row("ELIG-001")).toHaveTextContent("The new words of it.");
    expect(actsOf("ELIG-001")[0]).toBe("Check it again");
  });
});

describe("why it did not go through", () => {
  it.each<[number, string]>([
    [403, "Your role cannot answer these any more."],
    [429, "TenderOS is busy. Try again in a minute. Nothing was saved."],
    [500, "TenderOS could not save it. Try again."],
  ])("%i is said under the buttons, and focus stays", async (status, words) => {
    serve(...THREE());
    await show();
    api.approveCompliance.mockRejectedValueOnce(refused(status));
    await press("Confirm it is not met");
    expect(within(rowItem("ELIG-001")).getByRole("alert")).toHaveTextContent(words);
    expect(focused()).toBe(button("Confirm it is not met"));
    // It goes as the next press goes through.
    await press("Confirm it is not met");
    expect(screen.queryByText(words)).toBeNull();
  });

  it("the requirement has gone: the list is read, and what happened stands over it", async () => {
    serve(...THREE());
    await show();
    served.all = served.all.filter(({ display_code }) => display_code !== "ELIG-001");
    answers.entries = answers.entries.filter(({ id }) => id !== "a-ELIG-001");
    await press("Confirm it is not met");
    expect(screen.getByRole("status")).toHaveTextContent(
      "ELIG-001 is not on this bid's list any more.",
    );
    expect(list().flat()).not.toContain("ELIG-001");
    expect(focused()).toBe(title());
  });

  it("no answer came: it is read once, and what is there decides", async () => {
    serve(...THREE());
    await show();
    // It had arrived.
    api.approveCompliance.mockImplementationOnce(async (id) => {
      approve(id);
      throw new TypeError("lost");
    });
    await press("Confirm it is not met");
    expect(said).toEqual(["Confirmed. Two still need you."]);
    // And one that had not.
    api.approveCompliance.mockRejectedValueOnce(new TypeError("lost"));
    await press("Confirm there is no proof");
    expect(within(rowItem("ELIG-003")).getByRole("alert")).toHaveTextContent(
      "TenderOS did not answer, and the change is not on the bid. Try again.",
    );
    expect(api.getCompliance).toHaveBeenCalledTimes(2);
    expect(acts().approve).toBe(2);
  });

  it("nobody can say: “Check again” only reads", async () => {
    serve(...THREE());
    await show();
    api.approveCompliance.mockImplementationOnce(async (id) => {
      approve(id);
      throw new TypeError("lost");
    });
    api.getCompliance.mockRejectedValueOnce(new TypeError("lost"));
    await press("Confirm it is not met");
    expect(rowItem("ELIG-001")).toHaveTextContent("It is not known whether it was saved.");
    api.getCompliance.mockRejectedValueOnce(new TypeError("lost"));
    await press("Check again");
    expect(rowItem("ELIG-001")).toHaveTextContent("It is not known whether it was saved.");
    await press("Check again");
    expect(screen.queryByText("It is not known whether it was saved.")).toBeNull();
    expect(acts().approve).toBe(1);
    expect(rowItem("ELIG-001")).toHaveTextContent("confirmed by you");
  });
});

// ------------------------------------------------------------ TenderOS's in place of theirs

describe("an answer opened again", () => {
  it("TenderOS's is taken with its proof, and it is TenderOS's again", async () => {
    serve(openedAgain("ELIG-001", "fully_compliant"), answered("ELIG-002", "non_compliant"));
    const [its] = [[proof({ knowledge_item_title: "The newer one" })]];
    answers.proofs.set("a-ELIG-001", [[proof()], its]);
    await show();
    expect(actsOf("ELIG-001")).toEqual([
      "Keep my answer, met",
      "Take partly met",
      "Change the answer",
    ]);
    const shown = entry("ELIG-001").updated_at;
    await press("Take partly met");
    expect(api.takeTenderosAnswer.mock.calls).toEqual([["a-ELIG-001", shown]]);
    expect(said).toEqual(["TenderOS's answer, partly met, stands. One still needs you."]);
    expect(stateOf("ELIG-001")).toBe("Partly met");
    expect(openCodes()).toEqual(["ELIG-002"]);
    await press(row("ELIG-001"));
    expect(screen.getByRole("group", { name: "You have" })).toHaveTextContent("The newer one");
  });

  // TenderOS finds no proof, a person says met, the proof comes in, and TenderOS says met
  // too. Keeping theirs keeps the empty proof under it.
  it("from no proof to an answer that blocks nothing", async () => {
    serve(answered("ELIG-001", "evidence_unavailable"), ...met(1));
    await show();
    await press("Change the answer");
    await pick("Met");
    await type("Why?", "The accounts are with the finance office.");
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "Met without proof that counts still blocks the sign-off,",
    );
    await press("Save the answer");
    expect(stateOf("ELIG-001")).toBe("No valid proof");
    expect(entry("ELIG-001").blocks).toEqual(["compliant_decision_without_valid_evidence"]);
    // A person's: only a proof changes it.
    expect(button("Add the proof")).toHaveClass("btn--primary");

    checkedAgain("a-ELIG-001", "fully_compliant", [proof()]);
    await wait(11_000);
    await comeBack();
    expect(stateOf("ELIG-001")).toBe("Look again");
    expect(rowItem("ELIG-001")).toHaveTextContent("TenderOS says met now too:");
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "It blocks the sign-off until you take the new one. Your answer has no proof that counts, so it would still block it.",
    );
    expect(actsOf("ELIG-001")).toEqual([
      "Keep my answer, met",
      "Use TenderOS's answer and its proof",
      "Change the answer",
    ]);
    expect(button("Use TenderOS's answer and its proof")).toHaveClass("btn--primary");
    expect(button("Keep my answer, met")).not.toHaveClass("btn--primary");
    await press("Use TenderOS's answer and its proof");
    expect(entry("ELIG-001").blocks).toEqual([]);
    expect(stateOf("ELIG-001")).toBe("Met");
    expect(lead()).not.toContain("block");
  });

  it("the form does the same when both say the same and no reason is given", async () => {
    const both = openedAgain("ELIG-001", "fully_compliant", {
      tenderos: "fully_compliant",
      noProof: true,
    });
    serve(both);
    answers.proofs.set("a-ELIG-001", [[], [proof()]]);
    await show();
    await press("Change the answer");
    expect(rowItem("ELIG-001")).toHaveTextContent("It does not block the sign-off.");
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "Leave it empty to use TenderOS's answer and its proof.",
    );
    await press("Save the answer");
    expect(acts()).toEqual({ ...NONE, take: 1 });
    expect(entry("ELIG-001").blocks).toEqual([]);
  });
});

// ------------------------------------------------------------ the form

describe("changing an answer", () => {
  const openForm = async (...pairs: Pair[]) => {
    serve(...(pairs.length > 0 ? pairs : THREE()));
    await show();
    await press("Change the answer");
  };
  const form = () => screen.getByRole("group", { name: "Change the answer" });

  it("stands in the place of the buttons, on the answer there is, which has the focus", async () => {
    await openForm();
    const five = within(form()).getByRole("group", { name: "What is the answer?" });
    expect(
      within(five)
        .getAllByRole("radio")
        .map((one) => one.closest("label")!.textContent),
    ).toEqual([
      "Met",
      "Partly met",
      "Not met, as TenderOS says",
      "No proof yet",
      "We have to ask the client",
    ]);
    const picked = screen.getByRole("radio", { name: "Not met, as TenderOS says" });
    expect(picked).toBeChecked();
    expect(focused()).toBe(picked);
    expect(actsOf("ELIG-001")).toEqual([]);
    expect(form()).toHaveTextContent("Your reason and your name stay beside TenderOS's answer.");
  });

  it("the consequence goes with the answer that is picked, before anything is saved", async () => {
    await openForm();
    expect(form()).toHaveTextContent("It blocks the sign-off until you meet it");
    await pick("Met");
    expect(form()).toHaveTextContent("Met without proof that counts still blocks the sign-off");
    await pick("Partly met");
    expect(form()).toHaveTextContent("Partly met without proof that counts still blocks");
    // Said once on the row: the line for the answer as it is has gone.
    expect(rowItem("ELIG-001").textContent!.split("the sign-off").length - 1).toBe(1);
    expect(acts()).toEqual(NONE);
  });

  it("wants a reason first: at the box, with focus in it, and nothing is sent", async () => {
    await openForm();
    await pick("Met");
    await press("Save the answer");
    const why = screen.getByLabelText("Why?");
    expect(why).toHaveAccessibleDescription(/Say why\./);
    expect(focused()).toBe(why);
    expect(acts()).toEqual(NONE);
    await type("Why?", "We keep them for a year.");
    expect(why).not.toHaveAttribute("aria-invalid");
  });

  it("too long a reason is not sent", async () => {
    await openForm();
    await type("Why?", "x".repeat(2001));
    await press("Save the answer");
    expect(acts()).toEqual(NONE);
    expect(focused()).toBe(screen.getByLabelText("Why?"));
  });

  it("saves, and the row stays open to be looked at, with its proof read again", async () => {
    await openForm();
    const shown = entry("ELIG-001").updated_at;
    await pick("Partly met");
    await type("Why?", " Six months of the twelve. ");
    const before = api.getComplianceTrace.mock.calls.length;
    await press("Save the answer");
    expect(api.patchCompliance.mock.calls).toEqual([
      [
        "a-ELIG-001",
        {
          updated_at: shown,
          status: "partially_compliant",
          reasoning_summary: "Six months of the twelve.",
        },
      ],
    ]);
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(focused()).toBe(row("ELIG-001"));
    expect(said).toEqual(["Saved. No proof that counts stands behind it. Two still need you."]);
    expect(rowItem("ELIG-001")).toHaveTextContent("changed by you");
    expect(rowItem("ELIG-001")).toHaveTextContent("Six months of the twelve.");
    // TenderOS's own stands beside it.
    expect(rowItem("ELIG-001")).toHaveTextContent("TenderOS says not met:");
    expect(api.getComplianceTrace.mock.calls.length).toBe(before + 1);
  });

  it("TenderOS's own answer is taken, and the box for a reason goes", async () => {
    await openForm(changed("ELIG-001", "fully_compliant", { tenderos: "partially_compliant" }));
    await type("Why?", "Typed before.");
    await pick("Partly met, as TenderOS says");
    expect(screen.queryByLabelText("Why?")).toBeNull();
    expect(rowItem("ELIG-001")).toHaveTextContent("TenderOS's own reason stands beside it again.");
    // What was typed is there again for another answer.
    await pick("Not met");
    expect(screen.getByLabelText("Why?")).toHaveValue("Typed before.");
    await pick("Partly met, as TenderOS says");
    await press("Save the answer");
    expect(acts()).toEqual({ ...NONE, take: 1 });
  });

  it("left as it was: the button that opened it has the focus, and nothing is sent", async () => {
    await openForm();
    await type("Why?", "Not after all.");
    await press("Leave it as it was");
    expect(screen.queryByRole("group", { name: "Change the answer" })).toBeNull();
    expect(focused()).toBe(button("Change the answer"));
    await press("Change the answer");
    expect(screen.getByLabelText("Why?")).toHaveValue("");
    expect(acts()).toEqual(NONE);
  });

  it("what was typed waits in its row while another is open, and the bar names it", async () => {
    await openForm();
    await type("Why?", "The letter is on its way.");
    await press(row("ELIG-002"));
    expect(rowItem("ELIG-001")).toHaveTextContent("Not saved");
    await press("Finish review");
    expect(bar()).toHaveTextContent("What you wrote for ELIG-001 is not saved.");
    await press("Not yet");
    await press(row("ELIG-001"));
    expect(screen.getByLabelText("Why?")).toHaveValue("The letter is on its way.");
    expect(rowItem("ELIG-001")).not.toHaveTextContent("Not saved");
  });

  it("a form that nothing was typed in closes as another row opens", async () => {
    await openForm();
    await press(row("ELIG-002"));
    await press(row("ELIG-001"));
    expect(screen.queryByRole("group", { name: "Change the answer" })).toBeNull();
  });

  it("the second press of a double click on what opened it picks no answer", async () => {
    await openForm();
    fireEvent.click(screen.getByRole("radio", { name: "Met" }));
    await pressAtOnce("Save the answer");
    // What a held press leaves of the radio itself is a browser's to show: jsdom does
    // not put the old one back (e2e/compliance-page.spec.ts).
    expect(form()).toHaveTextContent("It blocks the sign-off until you meet it");
    expect(acts()).toEqual(NONE);
  });

  it("does not close on Escape, or what was written would go with one key", async () => {
    await openForm();
    await type("Why?", "The letter.");
    await act(async () => void fireEvent.keyDown(focused()!, { key: "Escape" }));
    expect(screen.getByLabelText("Why?")).toHaveValue("The letter.");
  });

  it("a refusal about the reason is said at the box", async () => {
    await openForm();
    await type("Why?", "Something.");
    api.patchCompliance.mockRejectedValueOnce(refused(422, "COMPLIANCE_REASON_REQUIRED"));
    await press("Save the answer");
    const why = screen.getByLabelText("Why?");
    expect(why).toHaveAccessibleDescription(/Say why\./);
    expect(focused()).toBe(why);
    api.patchCompliance.mockRejectedValueOnce(refused(500));
    await type("Why?", "Something else.");
    await press("Save the answer");
    expect(within(rowItem("ELIG-001")).getByRole("alert")).toHaveTextContent(
      "TenderOS could not save it. What you wrote is still here. Try again.",
    );
    expect(screen.getByLabelText("Why?")).toHaveValue("Something else.");
  });

  it("a colleague was first: theirs and mine are both there, and mine is sent on a press only", async () => {
    await openForm();
    await pick("Met");
    await type("Why?", "We keep them for a year.");
    const theirs = patch(
      "a-ELIG-001",
      { status: "partially_compliant", reasoning_summary: "Six months." },
      VIKRAM,
    );
    await press("Save the answer");
    const words = "Vikram Menon changed this to partly met while you were writing.";
    const what = screen.getByRole("group", { name: words });
    expect(focused()).toBe(what);
    expect(what).toHaveTextContent("The answerPartly met");
    expect(what).toHaveTextContent("WhySix months.");
    expect(screen.getByRole("radio", { name: "Met" })).toBeChecked();
    expect(screen.getByLabelText("Why?")).toHaveValue("We keep them for a year.");
    expect(acts().change).toBe(1);

    await press("Keep mine and save");
    expect(api.patchCompliance.mock.lastCall![1].updated_at).toBe(theirs.updated_at);
    expect(entry("ELIG-001")).toMatchObject({
      status: "fully_compliant",
      reasoning_summary: "We keep them for a year.",
    });
  });

  it("the bid was closed meanwhile: what was typed can still be read", async () => {
    await openForm();
    await type("Why?", "The letter is on its way.");
    served.bid = { ...served.bid, status: "submitted" };
    await wait(11_000);
    await comeBack();
    expect(screen.queryByLabelText("Why?")).toBeNull();
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "What you wrote is not saved: The letter is on its way.",
    );
    expect(actsOf("ELIG-001")).toEqual([]);
  });

  it("the requirement has gone: what was typed stands over the list", async () => {
    await openForm();
    await pick("Met");
    await type("Why?", "The letter is on its way.");
    served.all = served.all.filter(({ display_code }) => display_code !== "ELIG-001");
    await wait(11_000);
    await comeBack();
    expect(screen.getByRole("status")).toHaveTextContent(
      "ELIG-001 is not on this bid's list any more. What you wrote is not saved: Met: The letter is on its way.",
    );
  });
});

// ------------------------------------------------------------ a check

describe("Check it again", () => {
  it("is followed to its end: no buttons meanwhile, and what came of it", async () => {
    serve(...THREE());
    await show();
    await press("Check it again");
    expect(acts()).toEqual({ ...NONE, check: 1 });
    expect(rowItem("ELIG-001")).toHaveTextContent("TenderOS is waiting to check it");
    expect(actsOf("ELIG-001")).toEqual([]);
    expect(focused()).toBe(row("ELIG-001"));
    // Another row can be answered meanwhile.
    await press(row("ELIG-002"));
    expect(actsOf("ELIG-002")).toContain("Confirm it is partly met");
    checkedAgain("a-ELIG-001", "fully_compliant", [proof()]);
    checkIs(served.all[0].id, "succeeded");
    await operationsMoved();
    expect(said).toEqual(["ELIG-001. TenderOS checked it again and says met now."]);
    expect(stateOf("ELIG-001")).toBe("Met");
  });

  it("the first check of one that has no answer", async () => {
    serve(unchecked("ELIG-001"), ...met(2));
    await show();
    expect(actsOf("ELIG-001")).toEqual(["Check it"]);
    await press("Check it");
    expect(api.checkCompliance).toHaveBeenCalledOnce();
    expect(api.checkCompliance.mock.calls[0][0]).toBe(served.all[0].id);
  });

  it("is on the empty sheet for one with no proof", async () => {
    serve(answered("ELIG-003", "evidence_unavailable"));
    await show();
    expect(actsOf("ELIG-003")).toEqual([
      "Add the proof",
      "Confirm there is no proof",
      "Change the answer",
    ]);
    const sheet = screen.getByRole("group", { name: "You have nothing yet" });
    const check = within(sheet).getByRole("button", { name: "Check it again" });
    await press(check);
    expect(acts().check).toBe(1);
    expect(within(sheet).queryByRole("button", { name: "Check it again" })).toBeNull();
    expect(focused()).toBe(row("ELIG-003"));
  });

  it.each<[string, () => ApiError, string]>([
    [
      "the step is running",
      () => refused(409, apiClient.COMPLIANCE_STEP_RUNNING),
      "TenderOS is checking compliance for this bid now. Try again when that has finished.",
    ],
    [
      "the limit",
      () => refused(429, apiClient.MANUAL_ANALYSIS_LIMIT_REACHED),
      "This bid has had all the checks it may have in 24 hours. Try again later.",
    ],
    [
      "a cost check",
      () => refused(409, apiClient.COST_CHECK_PENDING),
      "This bid is waiting for a cost check.",
    ],
    [
      "closed",
      () => refused(409, "BID_CLOSED"),
      "This bid is closed now, so nothing can be checked.",
    ],
    ["the role", () => refused(403), "Your role cannot ask for this check any more."],
    ["busy", () => refused(429), "TenderOS is busy. Try again in a minute."],
  ])("%s: it says so, and the buttons are there again", async (_name, why, words) => {
    serve(...THREE());
    await show();
    api.checkCompliance.mockRejectedValueOnce(why());
    await press("Check it again");
    expect(within(rowItem("ELIG-001")).getByRole("alert")).toHaveTextContent(words);
    expect(actsOf("ELIG-001")).toContain("Check it again");
  });

  it("somebody set it aside: the row goes, and it says why", async () => {
    serve(...THREE());
    await show();
    api.checkCompliance.mockRejectedValueOnce(refused(409, apiClient.REQUIREMENT_SET_ASIDE));
    const [one] = served.all;
    const aside = { ...one, rejected_at: "2026-12-22T04:00:00Z" };
    served.all = served.all.map((each) => (each.id === one.id ? aside : each));
    await press("Check it again");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Somebody set ELIG-001 aside, so it needs no answer.",
    );
    expect(list().flat()).not.toContain("ELIG-001");
  });
});

describe("its words changed after it was answered", () => {
  it("a person can say yes without a check, and it needs nobody then", async () => {
    serve(reworded(answered("ELIG-001"), { by: VIKRAM }), answered("ELIG-002", "non_compliant"));
    await show();
    expect(actsOf("ELIG-001")).toEqual(["Check it again", "It is still met", "Change the answer"]);
    await press("It is still met");
    expect(acts()).toEqual({ ...NONE, approve: 1 });
    expect(stateOf("ELIG-001")).toBe("Met");
    expect(openCodes()).toEqual(["ELIG-002"]);
  });
});

// ------------------------------------------------------------ to the library and back

describe("Add the proof", () => {
  it("goes to the library, and Back comes to the same row, open and with the focus", async () => {
    serve(...THREE());
    await show();
    await press(row("ELIG-003"));
    await press("Add the proof");
    expect(screen.getByText("another page: /talent")).toBeInTheDocument();
    await press("Back in the browser");
    expect(openCodes()).toEqual(["ELIG-003"]);
    expect(focused()).toBe(row("ELIG-003"));
    expect(acts()).toEqual(NONE);
  });

  it("an address with a row that is not there, or with anything else, opens as without one", async () => {
    serve(...THREE());
    await show({ at: "#ELIG-099" });
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(focused()).toBe(document.body);
    endPage();
    startCompliance();
    serve(...THREE());
    await show({ at: "#%E0%A4%A" });
    expect(openCodes()).toEqual(["ELIG-001"]);
  });

  it("says what the library takes today, and who may add where this person may not", async () => {
    serve(answered("ELIG-003", "evidence_unavailable"));
    await show({ role: "approver" });
    expect(noButton("Add the proof")).toBeNull();
    expect(button("Confirm there is no proof")).toHaveClass("btn--primary");
    expect(screen.getByRole("group", { name: "You have nothing yet" })).toHaveTextContent(
      "A bid manager, a solution architect, a talent reviewer or an admin can add to it.",
    );
  });
});

describe("the question to the client", () => {
  const ASK = () =>
    answered("ELIG-001", "clarification_required", { question: "Which financial year?" });

  it("is copied, and says so for two seconds", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    serve(ASK());
    await show();
    expect(actsOf("ELIG-001")).toEqual(["Confirm we have to ask", "Change the answer"]);
    await press("Copy the question");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("Which financial year?");
    expect(said).toEqual(["The question is copied."]);
    expect(rowItem("ELIG-001")).toHaveTextContent("Copied.");
    await wait(2_000);
    expect(rowItem("ELIG-001")).not.toHaveTextContent("Copied.");
    // Nothing on it sounds as if TenderOS had asked.
    expect(rowItem("ELIG-001")).not.toHaveTextContent(/sent|asked them/);
  });

  it("is selected when the browser refuses to copy it", async () => {
    vi.stubGlobal("navigator", { userAgent: "Windows", clipboard: undefined });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    serve(ASK());
    await show();
    await press("Copy the question");
    expect(window.getSelection()!.toString()).toBe("Which financial year?");
    expect(said).toEqual(["The question is selected. Press Ctrl and C to copy it."]);
  });
});

describe("somebody who may only look", () => {
  it("has no button that changes anything, in any state", async () => {
    serve(
      openedAgain("ELIG-001", "fully_compliant"),
      reworded(answered("ELIG-002")),
      unchecked("ELIG-003"),
      answered("ELIG-004", "evidence_unavailable"),
      withoutProof(answered("ELIG-005")),
      ...met(2),
    );
    await show({ role: "proposal_writer" });
    for (const code of ["ELIG-002", "ELIG-003", "ELIG-004", "ELIG-005", "TECH-001"]) {
      await press(row(code));
      expect(actsOf(code)).toEqual([]);
    }
    expect(noButton(/Confirm|Check it|Change|Add the proof|Keep|Take/)).toBeNull();
    expect(acts()).toEqual(NONE);
  });
});
