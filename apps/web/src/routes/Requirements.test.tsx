import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { RequirementDetailResponse } from "../api/client";
import { bid, outcome, run } from "../home/testBids";
import { actId, rowId } from "../requirementList/rowIds";
import {
  REVIEWING,
  actsOf,
  band,
  bar,
  button,
  change,
  chips,
  comeBack,
  endPage,
  inRow,
  isOpen,
  key,
  lead,
  list,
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
  show,
  startPage,
  stateOf,
  streams,
  title,
  type,
  wait,
} from "../requirements/testPage";
import {
  ASHA,
  NOW,
  VIKRAM,
  decidedReview,
  looked,
  marked,
  needing,
  openReview,
  operation,
  otherReview,
  requirement,
  review,
  setAside,
  signOffSentBack,
  some,
} from "../requirements/testRequirements";

// The Requirements page as a person meets it: which rows are there and which is
// open, what a press sends, where focus goes and what is read out. The words of
// each case are the word files' own tests. Every bid and person is made up.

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

const focused = () => document.activeElement;
const idOf = (code: string) => `r-${code}`;
const READING = run({ status: "running", step: "extracting_requirements" });
const LATER = run({ status: "waiting_for_human", step: "awaiting_compliance_review" });
const CHECKED = [decidedReview(), otherReview("compliance_review")];
const alerts = () => screen.queryAllByRole("alert").map((one) => one.textContent);
const noAnswer = () => new TypeError("Failed to fetch");

beforeEach(() => {
  startPage();
  // jsdom has none, and it draws nothing. Where the page stands is
  // requirements-find.spec.ts's.
  vi.stubGlobal("scrollTo", () => {});
});
afterEach(endPage);

const TWO_LOOKS = () => [
  requirement("ELIG-001"),
  needing("EXP-002"),
  requirement("TECH-001"),
  needing("STAFF-003", "not_mandatory_on_page"),
];

describe("opening the page", () => {
  it("has one title, which speaks to the person, and the way back to the bid", async () => {
    served.all = TWO_LOOKS();
    await show();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(title()).toHaveTextContent("Asha, two requirements need a look.");
    expect(band()).toBe("two requirements need a look");
    expect(document.title).toBe("Requirements, TenderOS");
    expect(
      screen.getByRole("link", { name: "Signalling and telecom works, Phase 2" }),
    ).toHaveAttribute("href", "/tenders/b1");
  });

  it("puts those that need a look first, then the groups, and opens the first", async () => {
    served.all = [...TWO_LOOKS(), setAside("SUB-004")];
    await show();
    expect(list()).toEqual([
      ["Look at these first", "EXP-002", "STAFF-003"],
      ["Who may bid", "ELIG-001"],
      ["The work itself", "TECH-001"],
      ["Set aside", "SUB-004"],
    ]);
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(chips()).toEqual(["All 4", "Need a look 2", "Mandatory 4", "Set aside 1"]);
  });

  it("opens the first row when none needs a look", async () => {
    await show();
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(title()).toHaveTextContent("Asha, two requirements need your yes.");
  });

  it("says that it is not here for a bid that is gone, and that a failed read failed", async () => {
    api.getTender.mockRejectedValue(new ApiError(404, {}));
    await show();
    expect(title()).toHaveTextContent("This bid is not here");
  });

  it("opens when it is checked again after a failed read", async () => {
    api.listRequirements.mockRejectedValueOnce(new ApiError(503, {}));
    await show();
    expect(document.querySelector(".requirement-list")).toBeNull();
    await press("Check again");
    expect(openCodes()).toEqual(["ELIG-001"]);
  });

  it("asks for those set aside too, eight reads and the role table's, and none at rest", async () => {
    await show();
    expect(api.listRequirements).toHaveBeenCalledWith("b1", { includeSetAside: true });
    const reads = () =>
      [
        api.getTender,
        api.listGates,
        api.listRequirements,
        api.getRequirement,
        api.listActiveOperations,
        api.mintWorkflowEventsTicket,
        api.listDocuments,
        api.getOperation,
      ].map((one) => one.mock.calls.length);
    // The bid and its reviews once more, as the run's stream opens. The files
    // once: the review waits, so the page says which pages gave nothing.
    expect(reads()).toEqual([2, 2, 1, 1, 1, 1, 1, 0]);
    expect(api.listRolePermissions).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(reads()).toEqual([2, 2, 1, 1, 1, 1, 1, 0]);
  });
});

describe("the open row", () => {
  it("is one at a time, and its own press closes it", async () => {
    await show();
    await press(row("TECH-001"));
    expect(openCodes()).toEqual(["TECH-001"]);
    await press(row("TECH-001"));
    expect(openCodes()).toEqual([]);
  });

  it("shows its page of the tender once, with the line it came from in the band", async () => {
    served.all = [
      requirement("EXP-002", { requirement_text: "Complete three similar works in seven years." }),
    ];
    await show();
    expect(document.querySelectorAll(".paper-figure")).toHaveLength(1);
    expect(document.querySelector("mark.paper-figure__cited")).toHaveTextContent(
      "The bidder shall have completed two similar works in the last seven years.",
    );
  });

  it("is read when it opens, and not again until it changes", async () => {
    await show();
    await press(row("TECH-001"));
    await press(row("ELIG-001"));
    await press(row("TECH-001"));
    expect(api.getRequirement.mock.calls.map(([id]) => id)).toEqual(["r-ELIG-001", "r-TECH-001"]);
  });

  it("says that the page could not be read, and reads it on a press", async () => {
    api.getRequirement.mockRejectedValueOnce(new ApiError(503, {}));
    await show();
    expect(alerts()).toEqual(["The page could not be read."]);
    await press("Try again");
    expect(document.querySelectorAll(".paper-figure")).toHaveLength(1);
  });

  // jsdom does not scroll: that the page stays is a browser's test.
  it.each([
    ["beside the list", true],
    ["in the row", false],
  ])("keeps focus when what had it on the paper %s is gone", async (_where, matches) => {
    vi.stubGlobal("matchMedia", () => ({
      matches,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await show();
    api.getRequirement.mockRejectedValueOnce(new ApiError(503, {}));
    await press(row("TECH-001"));
    await press("Try again");
    expect(alerts()).toEqual([]);
    expect(focused()).toBe(row("TECH-001"));
  });

  it("is one Tab stop with the arrow keys running over every group", async () => {
    served.all = TWO_LOOKS();
    await show();
    const stops = () =>
      [...document.querySelectorAll<HTMLElement>(".requirement__row")].filter(
        (one) => one.tabIndex === 0,
      );
    expect(stops()).toEqual([row("EXP-002")]);
    row("EXP-002").focus();
    await key("ArrowDown");
    expect(focused()).toBe(row("STAFF-003"));
    await key("ArrowDown");
    expect(focused()).toBe(row("ELIG-001"));
    await key("End");
    expect(focused()).toBe(row("TECH-001"));
    await key("Home");
    expect(focused()).toBe(row("EXP-002"));
    expect(stops()).toEqual([row("EXP-002")]);
  });
});

describe("settling one", () => {
  it("confirms it, keeps it where it was, and opens the next that needs a look", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("It is right as it is");
    expect(api.patchRequirement).toHaveBeenCalledExactlyOnceWith("r-EXP-002", {
      action: "confirm",
    });
    expect(list()[0]).toEqual(["Look at these first", "EXP-002", "STAFF-003"]);
    expect(stateOf("EXP-002")).toBe("Confirmed by you");
    expect(openCodes()).toEqual(["STAFF-003"]);
    expect(focused()).toBe(row("STAFF-003"));
    expect(said).toEqual(["Confirmed. One still needs a look."]);
    expect(title()).toHaveTextContent("Asha, one requirement needs a look.");
  });

  it("goes to the title after the last, and the heading says who settled them", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("It is right as it is");
    await press("Make it optional");
    expect(api.patchRequirement).toHaveBeenLastCalledWith("r-STAFF-003", { mandatory: false });
    expect(focused()).toBe(title());
    expect(list()[0]).toEqual(["You settled these", "EXP-002", "STAFF-003"]);
    expect(said.at(-1)).toBe("STAFF-003 is optional now. Nothing is left to look at.");
    expect(title()).toHaveTextContent("Asha, four requirements need your yes.");
  });

  it("goes round to one that was passed over", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press(row("STAFF-003"));
    await press("It is mandatory");
    expect(focused()).toBe(row("EXP-002"));
    expect(isOpen("EXP-002")).toBe(true);
  });

  it("opens the row after a calm one that is confirmed", async () => {
    await show();
    await press("It is right as it is");
    expect(stateOf("ELIG-001")).toBe("Confirmed by you");
    expect(openCodes()).toEqual(["TECH-001"]);
    expect(focused()).toBe(row("TECH-001"));
    // The last of the list has none after it.
    await press("It is right as it is");
    expect(focused()).toBe(row("TECH-001"));
  });

  it("keeps the way back under the hand when one is set aside", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("Set it aside");
    expect(api.patchRequirement).toHaveBeenCalledWith("r-EXP-002", { action: "reject" });
    expect(stateOf("EXP-002")).toBe("Set aside");
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(focused()).toBe(button("Bring it back"));
    expect(said).toEqual(["EXP-002 is set aside. One still needs a look."]);

    await press("Bring it back");
    expect(api.patchRequirement).toHaveBeenLastCalledWith("r-EXP-002", { action: "restore" });
    expect(stateOf("EXP-002")).toBe("Does not match");
    expect(focused()).toBe(button("Correct it"));
    expect(said.at(-1)).toBe("EXP-002 is back. It needs a look.");
  });

  it("sends one change at a time", async () => {
    let answer: (one: RequirementDetailResponse) => void = () => {};
    api.patchRequirement.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    await show();
    await press("It is right as it is");
    await press(row("TECH-001"));
    expect(button("It is right as it is")).toBeDisabled();
    await press("It is right as it is");
    expect(api.patchRequirement).toHaveBeenCalledTimes(1);
    answer(change(idOf("ELIG-001"), { action: "confirm" }));
    await settle();
    expect(button("It is right as it is")).toBeEnabled();
  });
});

// The second press of a double click, or Enter twice, was meant for the row
// that was there before.
describe("a second press at once", () => {
  const RIGHT = "It is right as it is";

  it("does not close the row that has just opened by itself, nor press in it", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press(RIGHT);
    expect(focused()).toBe(row("STAFF-003"));
    await pressAtOnce(row("STAFF-003"));
    await pressAtOnce("It is mandatory");
    expect(openCodes()).toEqual(["STAFF-003"]);
    expect(api.patchRequirement).toHaveBeenCalledTimes(1);
    await press(row("STAFF-003"));
    expect(openCodes()).toEqual([]);
  });

  it("nor in a calm list, down to its last row", async () => {
    await show();
    await press(RIGHT);
    await pressAtOnce(row("TECH-001"));
    expect(openCodes()).toEqual(["TECH-001"]);
    // The last stays open, with "Set it aside" where that button was.
    await press(RIGHT);
    await pressAtOnce("Set it aside");
    expect(stateOf("TECH-001")).toBe("Confirmed by you");
    expect(api.patchRequirement).toHaveBeenCalledTimes(2);
  });

  it("does not bring back what was set aside by the first", async () => {
    await show();
    await press("Set it aside");
    await pressAtOnce("Bring it back");
    expect(stateOf("ELIG-001")).toBe("Set aside");
  });

  it("does not answer in the row a chip has opened, or a run that has read", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("Mandatory 4");
    await press(row("TECH-001"));
    await press("Need a look 2");
    expect(openCodes()).toEqual(["EXP-002"]);
    await pressAtOnce(RIGHT);
    expect(api.patchRequirement).not.toHaveBeenCalled();
  });

  it("is taken in a row the person opened, however soon after another change", async () => {
    await show();
    await press(RIGHT);
    await pressAtOnce(row("ELIG-001"));
    expect(openCodes()).toEqual(["ELIG-001"]);
    await pressAtOnce("Set it aside");
    expect(stateOf("ELIG-001")).toBe("Set aside");
  });
});

describe("the chips", () => {
  it("show one kind, and open the first row they show", async () => {
    served.all = [...TWO_LOOKS(), requirement("SUB-001", { mandatory: false })];
    await show();
    await press("Optional 1");
    expect(list()).toEqual([["How to send it", "SUB-001"]]);
    expect(openCodes()).toEqual(["SUB-001"]);
  });

  it("keep a row that is set aside until another is pressed, with its way back", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("Need a look 2");
    await press("Set it aside");
    expect(list()).toEqual([["Look at these first", "EXP-002", "STAFF-003"]]);
    expect(focused()).toBe(button("Bring it back"));
    await press("Need a look 1");
    expect(list()).toEqual([["Look at this one first", "STAFF-003"]]);
  });

  it("go back to All when the chosen one runs empty, and nothing settled leaves", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("Need a look 2");
    await press("It is right as it is");
    await press("It is mandatory");
    expect(button("All 4")).toHaveAttribute("aria-pressed", "true");
    expect(list()[0]).toEqual(["You settled these", "EXP-002", "STAFF-003"]);
    expect(list()).toHaveLength(3);
  });
});

describe("those set aside before", () => {
  const SAYS = "TenderOS checks nothing against";
  const group = () => document.querySelector(".requirement-list section:last-child")!;

  it("are told once what that means, and the open one says only who and when", async () => {
    served.all = [requirement("ELIG-001"), setAside("SUB-001"), setAside("SUB-002")];
    await show();
    await press(row("SUB-001"));
    expect(group()).toHaveTextContent(`${SAYS} these.`);
    expect(rowItem("SUB-001")).toHaveTextContent("Set aside by you on 20 Dec.");
    expect(rowItem("SUB-001")).not.toHaveTextContent(SAYS);
    // One is back, and the other is what the sentence is about.
    await press("Bring it back");
    expect(group()).toHaveTextContent(`${SAYS} this.`);
    await press(row("SUB-002"));
    await press("Bring it back");
    expect(group()).not.toHaveTextContent(SAYS);
  });

  it("one set aside just now is in no such group, and says it itself", async () => {
    await show();
    await press("Set it aside");
    expect(rowItem("ELIG-001")).toHaveTextContent(`Set aside by you today. ${SAYS} this.`);
  });
});

describe("changing one", () => {
  const open = async () => {
    served.all = [requirement("EXP-002", { compliance_checked: true }), requirement("TECH-001")];
    await show();
    await press("Change it");
  };
  const WORDS = "What you have to meet";

  it("opens with today's words and focus at their end", async () => {
    await open();
    const field = screen.getByLabelText<HTMLTextAreaElement>(WORDS);
    expect(field).toHaveValue("What EXP-002 asks for.");
    expect(focused()).toBe(field);
    expect(field.selectionStart).toBe(field.value.length);
    expect(actsOf("EXP-002")).toEqual([]);
  });

  it("sends only what was touched, and goes back to the row's own button", async () => {
    await open();
    await type(WORDS, "Two similar works.");
    await press("Save");
    expect(api.patchRequirement).toHaveBeenCalledExactlyOnceWith("r-EXP-002", {
      requirement_text: "Two similar works.",
    });
    expect(row("EXP-002")).toHaveTextContent("Two similar works.");
    expect(stateOf("EXP-002")).toBe("Changed by you");
    expect(focused()).toBe(row("EXP-002"));
    expect(said).toEqual(["Saved. Nothing is left to look at."]);
  });

  it("says what follows for its compliance answer, and only when the words differ", async () => {
    await open();
    const says = /Its compliance answer is asked again/;
    await type(WORDS, "WHAT EXP-002  asks for");
    expect(screen.queryByText(says)).toBeNull();
    await type(WORDS, "What EXP-002 asks for now.");
    expect(screen.getByText(says)).toBeInTheDocument();
  });

  it("sends nothing for empty words, or for none that changed", async () => {
    await open();
    await press("Save");
    expect(alerts()).toEqual(["Nothing has changed."]);
    await type(WORDS, "  ");
    await press("Save");
    expect(focused()).toBe(screen.getByLabelText(WORDS));
    expect(screen.getByText("Write what you have to meet.")).toBeInTheDocument();
    expect(api.patchRequirement).not.toHaveBeenCalled();
  });

  it("leaves on Escape while nothing is typed, back to the button that opened it", async () => {
    await open();
    await key("Escape");
    expect(focused()).toBe(button("Change it"));
    await press("Change it");
    await type(WORDS, "More.");
    await key("Escape");
    expect(screen.getByLabelText(WORDS)).toHaveValue("More.");
    await press("Leave it as it was");
    expect(focused()).toBe(document.getElementById(actId(idOf("EXP-002"), "change")));
    expect(api.patchRequirement).not.toHaveBeenCalled();
  });

  it("keeps what was typed while another row is open, and says it is not saved", async () => {
    await open();
    await type(WORDS, "Kept words.");
    await press(row("TECH-001"));
    expect(stateOf("EXP-002")).toBe("Not saved");
    await press("Finish review");
    expect(
      screen.getByRole("group", { name: "Finish the requirements review?" }),
    ).toHaveTextContent("What you wrote for EXP-002 is not saved.");
    await press("Not yet");
    await press(row("EXP-002"));
    expect(screen.getByLabelText(WORDS)).toHaveValue("Kept words.");
  });

  it("closes an untouched form when another row opens", async () => {
    await open();
    await press(row("TECH-001"));
    await press(row("EXP-002"));
    expect(screen.queryByLabelText(WORDS)).toBeNull();
  });

  it("keeps the words and says why when the api refuses", async () => {
    await open();
    await type(WORDS, "Two works.");
    api.patchRequirement.mockRejectedValueOnce(new ApiError(429, {}, 5));
    await press("Save");
    expect(alerts()).toEqual(["TenderOS is busy. Try again in a minute. Nothing was saved."]);
    expect(screen.getByLabelText(WORDS)).toHaveValue("Two works.");
  });

  it("finds out what became of a save that had no answer", async () => {
    await open();
    await type(WORDS, "Two works.");
    // It arrived, and the answer was lost.
    api.patchRequirement.mockImplementationOnce(async (id, body) => {
      change(id, body);
      throw noAnswer();
    });
    await press("Save");
    expect(stateOf("EXP-002")).toBe("Changed by you");
    expect(alerts()).toEqual([]);
  });

  it("offers to check again when nobody can say, and never sends twice", async () => {
    await open();
    await type(WORDS, "Two works.");
    api.patchRequirement.mockRejectedValueOnce(noAnswer());
    api.getRequirement.mockRejectedValueOnce(noAnswer());
    await press("Save");
    expect(alerts()).toEqual(["It is not known whether it was saved."]);
    await press("Check again");
    expect(alerts()).toEqual([
      "TenderOS did not answer, and the change is not on the bid. Try again.",
    ]);
    // That button has gone, and focus is still in the row.
    expect(focused()).toBe(row("EXP-002"));
    // "Save" is where it was.
    await pressAtOnce("Save");
    expect(api.patchRequirement).toHaveBeenCalledTimes(1);
  });

  it("is sent once more by one press after a refusal, also when that is a double click", async () => {
    await open();
    await type(WORDS, "Two works.");
    api.patchRequirement.mockRejectedValue(new ApiError(500, {}));
    await press("Save");
    // The refusal came between the two presses.
    await pressAtOnce("Save");
    await pressAtOnce(row("TECH-001"));
    expect(api.patchRequirement).toHaveBeenCalledTimes(1);
    expect(openCodes()).toEqual(["EXP-002"]);
    // Why it failed goes at the press, before there is an answer.
    api.patchRequirement.mockImplementation(() => new Promise(() => {}));
    await press("Save");
    await pressAtOnce(row("TECH-001"));
    expect(api.patchRequirement).toHaveBeenCalledTimes(2);
    expect(openCodes()).toEqual(["EXP-002"]);
  });

  it("opens the next that needs a look once one is corrected, and the last stays in hand", async () => {
    served.all = TWO_LOOKS();
    await show();
    await press("Correct it");
    await type(WORDS, "Two works.");
    await press("Save");
    expect(openCodes()).toEqual(["STAFF-003"]);
    expect(focused()).toBe(row("STAFF-003"));
    await press("Change it");
    await type(WORDS, "A site engineer.");
    await press("Save");
    expect(openCodes()).toEqual(["STAFF-003"]);
    expect(focused()).toBe(row("STAFF-003"));
    expect(said.at(-1)).toBe("Saved. Nothing is left to look at.");
  });
});

describe("a colleague at the same requirement", () => {
  const WORDS = "What you have to meet";
  const theirs = (body: Parameters<typeof change>[1]) => change(idOf("ELIG-001"), body, VIKRAM);

  it("is found before a confirm: nothing is sent and their words are shown", async () => {
    await show();
    await wait(11_000);
    theirs({ requirement_text: "Their words." });
    await press("It is right as it is");
    expect(api.patchRequirement).not.toHaveBeenCalled();
    expect(row("ELIG-001")).toHaveTextContent("Their words.");
    expect(alerts()).toEqual([
      "Vikram Menon changed this just now. Read it again before you decide.",
    ]);
  });

  it("is not looked for again within ten seconds of a read", async () => {
    await show();
    await press("It is right as it is");
    expect(api.getRequirement.mock.calls.filter(([id]) => id === "r-ELIG-001")).toHaveLength(1);
  });

  it("a confirm never goes over a mark that nobody has seen", async () => {
    await show();
    await wait(11_000);
    served.all = served.all.map((one) =>
      one.display_code === "ELIG-001"
        ? marked("ELIG-001", { requirement_text: one.requirement_text, updated_at: one.updated_at })
        : one,
    );
    await press("It is right as it is");
    expect(api.patchRequirement).not.toHaveBeenCalled();
    expect(stateOf("ELIG-001")).toBe("Look again");
    expect(alerts()).toEqual([
      "What it came from changed just now. Read it again before you decide.",
    ]);
  });

  it("a confirm never goes over an answer of TenderOS's that nobody has seen", async () => {
    await show();
    await wait(11_000);
    served.all = served.all.map((one) =>
      one.display_code === "ELIG-001"
        ? needing("ELIG-001", "not_on_page", { requirement_text: one.requirement_text })
        : one,
    );
    await press("It is right as it is");
    expect(api.patchRequirement).not.toHaveBeenCalled();
    expect(stateOf("ELIG-001")).toBe("Does not match");
    expect(alerts()).toEqual(["TenderOS has checked it since. Read it again before you decide."]);
  });

  it("a look that nobody asks for any more stops nothing", async () => {
    served.all = [needing("ELIG-001", "not_checked"), requirement("TECH-001")];
    await show();
    await wait(11_000);
    served.all = [requirement("ELIG-001"), requirement("TECH-001")];
    await press("It is right as it is");
    expect(api.patchRequirement).toHaveBeenCalledTimes(1);
    expect(stateOf("ELIG-001")).toBe("Confirmed by you");
  });

  it("shows both in the form, and keeps theirs in what this person did not touch", async () => {
    await show();
    await press("Change it");
    await type(WORDS, "My words.");
    await wait(11_000);
    theirs({ requirement_text: "Their words.", mandatory: false });
    await press("Save");
    expect(api.patchRequirement).not.toHaveBeenCalled();
    const box = screen.getByRole("group", {
      name: "Vikram Menon changed this while you were writing.",
    });
    expect(focused()).toBe(box);
    expect(box).toHaveTextContent("Their words.");
    expect(box).toHaveTextContent("No, it is optional");

    // The second press of a double click does not answer it.
    await pressAtOnce("Keep mine and save");
    expect(api.patchRequirement).not.toHaveBeenCalled();
    await press("Keep mine and save");
    expect(api.patchRequirement).toHaveBeenCalledExactlyOnceWith("r-ELIG-001", {
      requirement_text: "My words.",
    });
    expect(served.all[0]).toMatchObject({ requirement_text: "My words.", mandatory: false });
  });

  it("lets theirs stand, and closes the form", async () => {
    await show();
    await press("Change it");
    await type(WORDS, "My words.");
    theirs({ requirement_text: "Their words." });
    // Seen by the page before the save: no request is needed to tell.
    await comeBack();
    await press("Save");
    expect(api.patchRequirement).not.toHaveBeenCalled();
    await press("Use theirs");
    expect(row("ELIG-001")).toHaveTextContent("Their words.");
    expect(screen.queryByLabelText(WORDS)).toBeNull();
    expect(focused()).toBe(button("Change it"));
  });

  it("who set it aside leaves the words in sight, and they come back with it", async () => {
    await show();
    await press("Change it");
    await type(WORDS, "My words.");
    await wait(11_000);
    theirs({ action: "reject" });
    await press("Save");
    expect(alerts()).toEqual(["Vikram Menon set this one aside while you were writing."]);
    expect(rowItem("ELIG-001")).toHaveTextContent("What you wrote is not saved: My words.");
    await press("Bring it back");
    expect(screen.getByLabelText(WORDS)).toHaveValue("My words.");
  });

  it("settles one this person had not opened, and it stays where it was", async () => {
    served.all = TWO_LOOKS();
    await show();
    change(idOf("STAFF-003"), { action: "confirm" }, VIKRAM);
    await comeBack();
    expect(stateOf("STAFF-003")).toBe("Confirmed by Vikram Menon");
    expect(list()[0]).toEqual(["Look at these first", "EXP-002", "STAFF-003"]);
    expect(title()).toHaveTextContent("Asha, one requirement needs a look.");
  });

  it("says so when the requirement has gone, with what was typed", async () => {
    await show();
    await press("Change it");
    await type(WORDS, "My words.");
    served.all = [requirement("TECH-001")];
    await comeBack();
    expect(screen.getByText(/ELIG-001 is not on the bid any more/)).toHaveTextContent(
      "What you wrote is not saved: My words.",
    );
    expect(openCodes()).toEqual(["TECH-001"]);
  });
});

describe("checking one again", () => {
  const CHECK = "Check it again";
  const finish = async (id: string, more: object) => {
    served.operations = served.operations.map((one) =>
      one.target_id === id ? { ...one, ...more } : one,
    );
    await operationsMoved();
  };

  it("follows the check to its end, reads the requirement and says what came of it", async () => {
    served.all = [needing("ELIG-001", "not_checked"), requirement("TECH-001")];
    await show();
    await press(CHECK);
    expect(api.verifyRequirement).toHaveBeenCalledTimes(1);
    expect(stateOf("ELIG-001")).toBe("Checking");
    expect(rowItem("ELIG-001")).toHaveTextContent("This check is waiting its turn.");
    expect(actsOf("ELIG-001")).toEqual([]);
    expect(focused()).toBe(row("ELIG-001"));

    served.all = [requirement("ELIG-001"), requirement("TECH-001")];
    await finish(idOf("ELIG-001"), { status: "succeeded" });
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "TenderOS checked it again, and it matches its page.",
    );
    expect(said).toEqual(["ELIG-001. TenderOS checked it again, and it matches its page."]);
  });

  it("follows one that was going as the page opened, and says the api's words when it fails", async () => {
    served.all = [needing("ELIG-001", "not_checked")];
    served.operations = [operation(idOf("ELIG-001"), { status: "running" })];
    await show();
    expect(rowItem("ELIG-001")).toHaveTextContent("TenderOS is checking it against its page.");
    await finish(idOf("ELIG-001"), {
      status: "failed",
      error_code: "REQUIREMENT_TEXT_CHANGED",
      error_message: "Somebody changed it while it was checked.",
    });
    expect(rowItem("ELIG-001")).toHaveTextContent("Somebody changed it while it was checked.");
    expect(actsOf("ELIG-001")).toContain(CHECK);
  });

  it("says why a check was not begun, and where to go", async () => {
    served.all = [needing("ELIG-001", "did_not_match")];
    api.verifyRequirement.mockRejectedValueOnce(
      new ApiError(409, { error: { code: "COST_CHECK_PENDING", message: "", details: {} } }),
    );
    await show();
    await press(CHECK);
    expect(alerts()).toEqual(["This bid is waiting for a cost check."]);
    expect(inRow("ELIG-001").getByRole("link", { name: "Go to the bid" })).toHaveAttribute(
      "href",
      "/tenders/b1",
    );
  });

  it("is not offered where the page and the words are known to differ", async () => {
    served.all = [needing("EXP-002", "not_on_page")];
    await show();
    expect(actsOf("EXP-002")).toEqual(["Correct it", "It is right as it is", "Set it aside"]);
  });
});

describe("a requirement with no compliance answer", () => {
  const SAYS = "It has no compliance answer yet.";
  const later = () => {
    served.bid = { ...served.bid, run: LATER };
    served.gates = CHECKED;
    served.all = [
      looked("ELIG-001", "brought_back", ASHA, { compliance_checked: false }),
      requirement("TECH-001", { compliance_checked: true }),
    ];
  };

  it("says so once compliance is under review, asks for one, and says where it is", async () => {
    later();
    await show();
    expect(rowItem("ELIG-001")).toHaveTextContent(SAYS);
    // It can be found in a long list, and is no news in the title.
    expect(stateOf("ELIG-001")).toBe("No compliance answer");
    expect(stateOf("TECH-001")).toBe("Mandatory");
    expect(actsOf("ELIG-001")).toEqual([
      "Check its compliance",
      "Change it",
      "Split it",
      "Join it",
      "Set it aside",
    ]);
    await press("Check its compliance");
    expect(api.checkCompliance).toHaveBeenCalledTimes(1);
    expect(rowItem("ELIG-001")).toHaveTextContent("This check is waiting its turn.");
    served.all = served.all.map((one) => ({ ...one, compliance_checked: true }));
    served.operations = served.operations.map((one) => ({ ...one, status: "succeeded" }));
    await operationsMoved();
    expect(rowItem("ELIG-001")).toHaveTextContent("somebody still confirms it there");
    expect(inRow("ELIG-001").getByRole("link", { name: "Go to compliance" })).toHaveAttribute(
      "href",
      "/tenders/b1/compliance",
    );
    expect(noButton("Check its compliance")).toBeNull();
  });

  it("tells a proposal writer who can ask, and gives no button", async () => {
    later();
    await show({ role: "proposal_writer" });
    expect(rowItem("ELIG-001")).toHaveTextContent(/yet\. A bid manager, .* can have it checked\./);
    expect(noButton("Check its compliance")).toBeNull();
    // They may still change it.
    expect(actsOf("ELIG-001")).toContain("Change it");
  });

  it("says nothing before the review of compliance has opened, or while it is checked", async () => {
    later();
    served.gates = [decidedReview()];
    await show();
    expect(rowItem("ELIG-001")).not.toHaveTextContent(SAYS);
  });

  it("says nothing while the step works again", async () => {
    later();
    served.bid = {
      ...served.bid,
      run: run({ status: "running", step: "running_specialists" }),
    };
    await show();
    expect(rowItem("ELIG-001")).not.toHaveTextContent(SAYS);
    expect(noButton("Check its compliance")).toBeNull();
  });

  // The run checks compliance again as soon as this review is finished.
  it("says nothing while this review is open again after the sign-off, or read again", async () => {
    later();
    const signOff = signOffSentBack("x", { decided_at: "2026-12-21T06:20:00Z" });
    const again = { gate_id: "g-2", send_back_number: 1, reopened_from_gate_id: signOff.gate_id };
    served.bid = { ...served.bid, run: REVIEWING };
    served.gates = [...CHECKED, signOff, openReview(again)];
    await show();
    expect(bar()).not.toBeNull();
    expect(rowItem("ELIG-001")).not.toHaveTextContent(SAYS);
    expect(stateOf("ELIG-001")).toBe("Brought back by you");
    expect(actsOf("ELIG-001")).toEqual(["Change it", "Split it", "Join it", "Set it aside"]);

    served.bid = { ...served.bid, run: READING };
    served.gates = [...CHECKED, signOff, decidedReview("request_changes", again)];
    await wait(11_000);
    await comeBack();
    expect(title()).toHaveTextContent("TenderOS is reading the tender again.");
    expect(rowItem("ELIG-001")).not.toHaveTextContent(SAYS);
    expect(noButton("Check its compliance")).toBeNull();
  });

  it("says that the step is at work when the api finds it so", async () => {
    later();
    api.checkCompliance.mockRejectedValueOnce(
      new ApiError(409, { error: { code: "COMPLIANCE_STEP_RUNNING", message: "", details: {} } }),
    );
    await show();
    await press("Check its compliance");
    expect(alerts()).toEqual([
      "TenderOS is checking compliance for this bid now. Try again when that has finished.",
    ]);
  });
});

describe("the review", () => {
  const decide = (updated: ReturnType<typeof decidedReview>, step = REVIEWING) =>
    api.decideGate.mockImplementation(async () => {
      served.gates = [updated];
      served.bid = { ...served.bid, run: step };
      return updated;
    });

  it("is finished from the bar, and the page stays with what came of it", async () => {
    served.all = TWO_LOOKS();
    decide(decidedReview("approve", { at: NOW }), run({ step: "running_specialists" }));
    await show();
    expect(bar()).toHaveTextContent("Two still need a look. You or Vikram Menon can finish");
    await press("Finish review");
    const asked = screen.getByRole("group", { name: "Finish the requirements review?" });
    expect(asked).toHaveTextContent("Two still need a look. They are taken as they stand.");
    await press("Finish and move on");
    expect(api.decideGate).toHaveBeenCalledExactlyOnceWith(
      "g-1",
      { decision: "approve", notes: null, waive: false },
      expect.any(String),
    );
    expect(title()).toHaveTextContent("The requirements are confirmed.");
    expect(band()).toBeNull();
    expect(bar()).toBeNull();
    expect(focused()).toBe(title());
    expect(lead()).toContain("Two were taken as they stood, without a look.");
    // They keep their state, their buttons and the chip.
    expect(stateOf("EXP-002")).toBe("Does not match");
    expect(actsOf("EXP-002")).toContain("Correct it");
    expect(chips()).toContain("Need a look 2");
    expect(list()[0]).toEqual(["These still need a look", "EXP-002", "STAFF-003"]);
  });

  it("reads the list and the reviews again as a question opens, and counts those", async () => {
    await show();
    served.all = [...served.all, ...some(3, "SEC")];
    await press("Finish review");
    expect(api.listRequirements).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("group", { name: /^Finish the/ })).toHaveTextContent("these five");
    expect(title()).toHaveTextContent("five requirements need your yes");
  });

  it("is sent back with a note, and TenderOS is said to read again at once", async () => {
    decide(decidedReview("request_changes", { notes: "Look at clause 4.2." }));
    await show();
    await press("Send back");
    await press("Send back");
    expect(api.decideGate).not.toHaveBeenCalled();
    await type("What to look at again", "Look at clause 4.2.");
    await press("Send back");
    expect(title()).toHaveTextContent("TenderOS is reading the tender again.");
    expect(document.querySelector(".outcome__note")).toHaveTextContent("Look at clause 4.2.");
    expect(lead()).toContain("It looks for what your note says.");
    expect(bar()).toBeNull();
    // Readable, with no states and no buttons.
    expect(actsOf("ELIG-001")).toEqual([]);
  });

  it("is stopped, and everything found is still here", async () => {
    decide(
      decidedReview("reject"),
      run({ status: "cancelled", step: "awaiting_requirement_review" }),
    );
    await show();
    await press("Stop the bid");
    await press("Stop the bid");
    expect(title()).toHaveTextContent("This bid is stopped.");
    expect(list()).toHaveLength(2);
  });

  it("somebody else finished is said once, with the note that was not sent", async () => {
    await show();
    await press("Send back");
    await type("What to look at again", "Look at clause 4.2.");
    served.gates = [decidedReview("approve", { by: VIKRAM })];
    served.bid = { ...served.bid, run: run({ step: "running_specialists" }) };
    await wait(10_000);
    await streams[0].message();
    await wait(10_000);
    expect(title()).toHaveTextContent("The requirements are confirmed.");
    expect(alerts().join()).toContain("Vikram Menon approved this review while you were writing");
    expect(document.querySelector(".reqs-now")).toHaveTextContent(
      "Your note was not sent: Look at clause 4.2.",
    );
    expect(said.filter((words) => words.includes("Vikram Menon"))).toHaveLength(1);
  });

  it("is refused to somebody whose role has changed, who still reads why and their note", async () => {
    api.decideGate.mockRejectedValue(
      new ApiError(403, { error: { code: "FORBIDDEN", message: "", details: {} } }),
    );
    api.getGate.mockImplementation(async () => ({
      ...openReview(),
      can_decide: false,
      deciders: [{ user_id: VIKRAM.id, display_name: VIKRAM.name, role: "bid_manager" }],
    }));
    await show();
    await press("Send back");
    await type("What to look at again", "Look at clause 4.2.");
    await press("Send back");
    expect(noButton("Finish review")).toBeNull();
    expect(bar()).toHaveTextContent("Your role cannot decide this review");
    expect(bar()).toHaveTextContent("Your note was not sent: Look at clause 4.2.");
  });

  it("is waiting on others for somebody who may only look", async () => {
    served.all = TWO_LOOKS();
    served.gates = [openReview({ can_decide: false })];
    await show({ role: "talent_reviewer" });
    expect(title()).toHaveTextContent("Two requirements still need a look.");
    expect(band()).toBeNull();
    expect(bar()).toHaveTextContent("Two still need a look. Waiting on");
    expect(within(bar()!).queryAllByRole("button")).toEqual([]);
    expect(actsOf("EXP-002")).toEqual([]);
    expect(stateOf("EXP-002")).toBe("Does not match");
    expect(api.listActiveOperations).not.toHaveBeenCalled();
  });
});

describe("a run while the page is open", () => {
  it("shows no list and no bar while the tender is read for the first time", async () => {
    served.bid = {
      ...served.bid,
      run: { ...READING, extraction: { done: 12, total: 30 } },
    };
    served.all = [];
    served.gates = [];
    await show();
    expect(title()).toHaveTextContent("TenderOS is reading the tender, Asha.");
    expect(lead()).toContain("12 of 30 parts read.");
    expect(document.querySelector(".reqs__wait")).not.toBeNull();
    expect(bar()).toBeNull();
  });

  it("shows the older list with no states, no look chip and no buttons", async () => {
    served.bid = { ...served.bid, run: READING };
    served.all = TWO_LOOKS();
    served.gates = [];
    await show();
    expect(chips()).toEqual(["All 4", "Mandatory 4"]);
    expect(list().map(([heading]) => heading)).toEqual([
      "Who may bid",
      "What you have done before",
      "The work itself",
      "Your people",
    ]);
    expect(stateOf("EXP-002")).toBe("Mandatory");
    expect(document.querySelector(".requirement__buttons")).toBeNull();
  });

  it("puts the new list on the page when it has read, in order, and says so once", async () => {
    served.bid = { ...served.bid, run: READING };
    served.gates = [];
    served.all = [];
    await show();
    served.bid = { ...served.bid, run: REVIEWING };
    served.gates = [openReview()];
    served.all = TWO_LOOKS();
    await wait(11_000);
    expect(list()[0]).toEqual(["Look at these first", "EXP-002", "STAFF-003"]);
    expect(openCodes()).toEqual(["EXP-002"]);
    expect(said).toEqual(["The tender is read. Asha, two requirements need a look."]);
  });

  it("asks at most twelve times in a minute while it reads, and says when it stops asking", async () => {
    served.bid = { ...served.bid, run: { ...READING, extraction: { done: 1, total: 30 } } };
    served.gates = [];
    served.all = [];
    await show();
    const before = api.getTender.mock.calls.length;
    for (let part = 2; part < 14; part += 1) {
      served.bid = { ...served.bid, run: { ...READING, extraction: { done: part, total: 30 } } };
      await wait(5_000);
    }
    expect(api.getTender.mock.calls.length - before).toBeLessThanOrEqual(12);
    expect(api.listRequirements).toHaveBeenCalledTimes(1);
    await wait(16 * 60_000);
    expect(screen.getByText(/TenderOS has stopped checking this page by itself/)).toBeVisible();
  });

  it("leaves an open form where it is, and its save goes through", async () => {
    await show();
    await press("Change it");
    await type("What you have to meet", "My words.");
    served.bid = { ...served.bid, run: READING };
    served.gates = [];
    await comeBack();
    expect(title()).toHaveTextContent("TenderOS is reading the tender, Asha.");
    expect(
      screen.getByText(/TenderOS has started reading the tender\. You can save/),
    ).toBeVisible();
    await press("Save");
    expect(served.all[0].requirement_text).toBe("My words.");
    expect(said.at(-1)).toBe("Saved.");
  });

  it("a run that failed as it read is not said to be reading", async () => {
    served.bid = {
      ...served.bid,
      run: { ...READING, status: "failed" },
      outcome: outcome("failed"),
    };
    served.gates = [];
    served.all = [];
    await show();
    expect(title()).toHaveTextContent("TenderOS did not get through the tender.");
    await wait(60_000);
    expect(api.getTender).toHaveBeenCalledTimes(1);
  });
});

describe("a bid whose list can only be read", () => {
  it.each([
    ["signed off", { outcome: outcome("signed_off"), run: run({ status: "completed" }) }],
    ["closed", { status: "won" as const }],
  ])("%s: no buttons, no bar, no chip that asks for a look", async (_name, more) => {
    served.bid = bid({ ...served.bid, ...more });
    served.gates = [decidedReview()];
    served.all = [marked("TECH-003"), requirement("ELIG-001"), setAside("SUB-001")];
    await show();
    expect(bar()).toBeNull();
    expect(document.querySelector(".requirement__buttons")).toBeNull();
    expect(chips()).toEqual(["All 2", "Mandatory 2", "Set aside 1"]);
    expect(list()[0][0]).toBe("Who may bid");
    expect(document.body).not.toHaveTextContent(/block/);
  });
});

describe("a file that was replaced", () => {
  it("is what the title is about, with the count of those only", async () => {
    served.bid = { ...served.bid, run: LATER };
    served.gates = CHECKED;
    served.all = [marked("TECH-003"), marked("TECH-004"), needing("EXP-002")].map((one) => ({
      ...one,
      compliance_checked: true,
    }));
    await show();
    expect(title()).toHaveTextContent("Asha, two requirements need another look.");
    expect(chips()).toContain("Need a look 3");
    expect(actsOf("EXP-002")).toEqual(["Correct it", "It is right as it is", "Set it aside"]);
    expect(api.listDocuments).toHaveBeenCalledExactlyOnceWith("b1", true);
    await press(row("TECH-003"));
    expect(actsOf("TECH-003")).toEqual(["It still holds", "Change it", "Set it aside"]);
  });
});

describe("a list of 300", () => {
  it("draws every row, one open", async () => {
    served.all = some(300);
    await show();
    expect(document.querySelectorAll(".requirement__row")).toHaveLength(300);
    expect(openCodes()).toHaveLength(1);
    expect(document.getElementById(rowId(idOf("TECH-300")))).not.toBeNull();
  });

  it("says who joined or split one, with no name when that person has left", async () => {
    served.all = [
      looked("TECH-001", "joined", VIKRAM),
      requirement("TECH-002", { last_review: review("split", { id: "u-x", name: null }) }),
    ];
    await show();
    expect([stateOf("TECH-001"), stateOf("TECH-002")]).toEqual(["Joined by Vikram Menon", "Split"]);
  });
});
