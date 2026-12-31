import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import {
  ASHA,
  VIKRAM,
  answered,
  changed,
  confirmed,
  decidedCompliance,
  met,
  openCompliance,
  openedAgain,
  proof,
  reworded,
  signOffBackToCompliance,
  unchecked,
  withoutProof,
} from "../compliance/testCompliance";
import {
  WAITING,
  answers,
  checkIs,
  list,
  put,
  serve,
  show,
  startCompliance,
} from "../compliance/testPage";
import { doc } from "../documents/page/testDocs";
import { outcome, run } from "../home/testBids";
import {
  band,
  bar,
  chips,
  comeBack,
  endPage,
  key,
  lead,
  noButton,
  openCodes,
  operationsMoved,
  press,
  row,
  rowItem,
  said,
  served,
  settle,
  stateOf,
  streams,
  title,
  type,
  wait,
} from "../requirements/testPage";
import { operation, place, requirement } from "../requirements/testRequirements";

// The Compliance page as a person meets it: which rows are there and which is
// open, the two sheets beside it, where focus goes and what is read out. The
// words of each case are the word files' own tests, and what is asked of the api
// useCompliancePage.test.ts's. Every bid and person is made up.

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
  // jsdom has none, and where the page stands is a browser's test.
  vi.stubGlobal("scrollTo", () => {});
});
afterEach(endPage);

const CHECKING = run({ status: "running", step: "running_specialists" });
const TEAM = run({ status: "waiting_for_human", step: "awaiting_resource_selection" });

const focused = () => document.activeElement;
const alerts = () => screen.queryAllByRole("alert").map((one) => one.textContent);
const sheet = (name: string) => screen.getByRole("group", { name });
const reads = () =>
  [api.getRequirement, api.getComplianceTrace].map((one) => one.mock.calls.length);
const onWideWindow = () =>
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

// One of each: what blocks, what does not, and two met ones.
const MIXED = () => [
  answered("ELIG-001"),
  answered("SEC-001", "non_compliant"),
  answered("STAFF-003", "partially_compliant"),
  answered("ELIG-005", "evidence_unavailable"),
  answered("TECH-001"),
];

describe("opening the page", () => {
  it("has one title, which speaks to the person, and the way back to the bid", async () => {
    serve(...MIXED());
    await show();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(title()).toHaveTextContent("Asha, three answers need you.");
    expect(band()).toBe("three answers need you");
    expect(lead()).toBe(
      "Two of the five requirements are met, each with proof from your library. Two of the other three block the sign-off.",
    );
    expect(document.title).toBe("Compliance, TenderOS");
    expect(
      screen.getByRole("link", { name: "Signalling and telecom works, Phase 2" }),
    ).toHaveAttribute("href", "/tenders/b1");
  });

  it("puts what blocks first, then what needs a look, then the met ones in their groups", async () => {
    serve(...MIXED());
    await show();
    expect(list()).toEqual([
      ["These block the sign-off", "ELIG-005", "SEC-001"],
      ["Look at this one too", "STAFF-003"],
      ["Two met, each with proof"],
      ["Who may bid", "ELIG-001"],
      ["The work itself", "TECH-001"],
    ]);
    expect(openCodes()).toEqual(["ELIG-005"]);
    expect(chips()).toEqual(["All 5", "Need you 3", "Block the sign-off 2", "Met 2"]);
  });

  it("puts one that needs somebody again over all of them, then one that was not checked", async () => {
    serve(
      ...MIXED(),
      openedAgain("SUB-001", "fully_compliant"),
      unchecked("TECH-009"),
      withoutProof(confirmed(answered("COM-001"))),
    );
    await show();
    expect(list().slice(0, 4)).toEqual([
      ["Look at this one again", "SUB-001"],
      ["Not checked yet", "TECH-009"],
      ["These block the sign-off", "ELIG-005", "COM-001", "SEC-001"],
      ["Look at this one too", "STAFF-003"],
    ]);
  });

  it("with nothing left to answer, opens the first that blocks", async () => {
    serve(...met(2), withoutProof(confirmed(answered("SEC-001"), VIKRAM)));
    await show();
    expect(title()).toHaveTextContent(
      "Asha, nothing needs you, but one still blocks the sign-off.",
    );
    expect(openCodes()).toEqual(["SEC-001"]);
  });

  it("and the first row when nothing blocks either", async () => {
    serve(...met(3));
    await show();
    expect(title()).toHaveTextContent("Asha, all three are met.");
    expect(openCodes()).toEqual(["TECH-001"]);
  });

  it("says that it is not here for a bid that is gone", async () => {
    api.getTender.mockRejectedValue(new ApiError(404, {}));
    await show();
    expect(title()).toHaveTextContent("This bid is not here");
  });

  it("opens when it is checked again after a failed read", async () => {
    api.listCompliance.mockRejectedValueOnce(new ApiError(503, {}));
    await show();
    expect(document.querySelector(".requirement-list")).toBeNull();
    await press("Check again");
    expect(openCodes()).toEqual(["SEC-001"]);
  });

  it("asks twelve times in all, and nothing while it rests", async () => {
    await show();
    const asked = () =>
      Object.values(api).reduce(
        (all, one) => all + (vi.isMockFunction(one) ? one.mock.calls.length : 0),
        0,
      );
    // Eleven, and the stream itself, which is no call of the client's.
    expect(asked()).toBe(11);
    expect(streams).toHaveLength(1);
    await wait(60_000);
    expect(asked()).toBe(11);
  });
});

describe("the open row", () => {
  it("is one at a time, and its own press closes it", async () => {
    await show();
    await press(row("TECH-001"));
    expect(openCodes()).toEqual(["TECH-001"]);
    await press(row("TECH-001"));
    expect(openCodes()).toEqual([]);
    expect(screen.queryByRole("group", { name: "They ask" })).toBeNull();
  });

  it("costs two reads, and none when it was open before", async () => {
    await show();
    expect(reads()).toEqual([1, 1]);
    await press(row("TECH-001"));
    expect(reads()).toEqual([2, 2]);
    await press(row("SEC-001"));
    await press(row("TECH-001"));
    expect(reads()).toEqual([2, 2]);
  });

  it("reads its proof again once the answer is another one", async () => {
    await show();
    put(confirmed(answered("SEC-001", "non_compliant"), VIKRAM));
    await comeBack();
    expect(api.getComplianceTrace.mock.calls.map(([id]) => id)).toEqual(["a-SEC-001", "a-SEC-001"]);
    expect(row("SEC-001")).toHaveTextContent("confirmed by Vikram Menon");
  });

  it("one that was not checked has no proof to read", async () => {
    serve(unchecked("ELIG-001"));
    await show();
    expect(reads()).toEqual([1, 0]);
    expect(rowItem("ELIG-001")).toHaveTextContent("Nobody can answer it until it is checked.");
    expect(sheet("Not checked yet")).toBeInTheDocument();
  });

  it("is one Tab stop with the arrow keys running over every heading", async () => {
    serve(...MIXED());
    await show();
    const stops = () =>
      [...document.querySelectorAll<HTMLElement>(".requirement__row")].filter(
        (one) => one.tabIndex === 0,
      );
    expect(stops()).toEqual([row("ELIG-005")]);
    row("ELIG-005").focus();
    for (const code of ["SEC-001", "STAFF-003", "ELIG-001", "TECH-001"]) {
      await key("ArrowDown");
      expect(focused()).toBe(row(code));
    }
    await key("Home");
    expect(focused()).toBe(row("ELIG-005"));
  });

  it("has its answer and what that means in its name and under it", async () => {
    await show();
    expect(row("SEC-001")).toHaveAccessibleName(
      "What SEC-001 asks for. Not met TenderOS says why of SEC-001. p. 17 · SEC-001 · Mandatory",
    );
    expect(rowItem("SEC-001")).toHaveTextContent(
      "It blocks the sign-off until you meet it, or an approver waives it.",
    );
  });
});

describe("the two sheets", () => {
  it("are two named groups, once on the page, in the row on a narrow window", async () => {
    serve(answered("TECH-001"));
    await show();
    expect(screen.getAllByRole("group", { name: /^(They ask|You have)$/ })).toHaveLength(2);
    expect(rowItem("TECH-001")).toContainElement(sheet("They ask"));
    expect(rowItem("TECH-001")).toContainElement(sheet("You have"));
    expect(document.querySelector(".reqs__paper")).toBeNull();
    expect(sheet("They ask")).toHaveTextContent("two similar works in the last seven years");
    expect(sheet("You have")).toHaveTextContent("interlocking works on two metro lines");
  });

  it("stand beside the list on a wide one", async () => {
    onWideWindow();
    await show();
    const beside = document.querySelector<HTMLElement>(".reqs__paper")!;
    expect(beside).toContainElement(sheet("They ask"));
    expect(beside).toContainElement(sheet("You have nothing yet"));
    expect(document.querySelectorAll(".sheets")).toHaveLength(1);
  });

  it("both change with the row, and focus stays on it", async () => {
    onWideWindow();
    serve(
      answered("TECH-001"),
      answered("TECH-002", "fully_compliant", {}, { citations: [place({ text: "Item two." })] }),
    );
    answers.proofs.set("a-TECH-002", [[proof({ excerpt: "A second proof." })]]);
    await show();
    await press(row("TECH-002"));
    expect(sheet("They ask")).toHaveTextContent("Item two.");
    expect(sheet("You have")).toHaveTextContent("A second proof.");
    expect(focused()).toBe(row("TECH-002"));
  });

  it("say so when either could not be read, and read it on a press", async () => {
    serve(answered("TECH-001"));
    api.getRequirement.mockRejectedValueOnce(new ApiError(503, {}));
    api.getComplianceTrace.mockRejectedValueOnce(new ApiError(503, {}));
    await show();
    expect(alerts()).toEqual(["The page could not be read.", "The proof could not be read."]);
    await press(within(sheet("You have")).getByRole("button", { name: "Try again" }));
    expect(alerts()).toEqual(["The page could not be read."]);
    expect(sheet("You have")).toHaveTextContent("interlocking works on two metro lines");
    await press("Try again");
    expect(alerts()).toEqual([]);
  });

  it("a replaced file is looked up once, for all the rows it is in", async () => {
    const old = [place({ document_superseded: true })];
    serve(
      answered("TECH-001", "fully_compliant", {}, { citations: old }),
      answered("TECH-002", "fully_compliant", {}, { citations: old }),
    );
    served.docs = [doc("tender.pdf")];
    await show();
    await press(row("TECH-002"));
    expect(api.listDocuments).toHaveBeenCalledExactlyOnceWith("b1", true);
  });
});

describe("the question to the client", () => {
  const ASK = { question: "Is a joint venture accepted?" };

  it("is there where that is the answer", async () => {
    serve(answered("LEGAL-001", "clarification_required", ASK));
    await show();
    expect(stateOf("LEGAL-001")).toBe("Ask the client");
    expect(rowItem("LEGAL-001").querySelector("blockquote.proof__quote")).toBeNull();
    expect(rowItem("LEGAL-001").querySelector(".answer__question")).toHaveTextContent(
      "What to ask the client" + "Is a joint venture accepted?",
    );
  });

  it("and is nothing to do once a person has answered otherwise", async () => {
    const theirs = changed("LEGAL-001", "fully_compliant", { tenderos: "clarification_required" });
    serve({ ...theirs, entry: { ...theirs.entry!, ...ASK } });
    await show();
    expect(document.body).not.toHaveTextContent("Is a joint venture accepted?");
    expect(rowItem("LEGAL-001")).toHaveTextContent("TenderOS says to ask the client:");
  });
});

describe("the chips", () => {
  it("show one kind, and open the first row they show", async () => {
    serve(...MIXED());
    await show();
    await press("Met 2");
    expect(list()).toEqual([
      ["Two met, each with proof"],
      ["Who may bid", "ELIG-001"],
      ["The work itself", "TECH-001"],
    ]);
    expect(openCodes()).toEqual(["ELIG-001"]);
    await press("Block the sign-off 2");
    expect(list()).toEqual([["These block the sign-off", "ELIG-005", "SEC-001"]]);
  });

  it("keep a row that a colleague has settled where it was", async () => {
    serve(...MIXED());
    await show();
    put(confirmed(answered("ELIG-005", "evidence_unavailable"), VIKRAM));
    await comeBack();
    expect(list()[0]).toEqual(["These block the sign-off", "ELIG-005", "SEC-001"]);
    expect(chips()).toEqual(["All 5", "Need you 2", "Block the sign-off 2", "Met 2"]);
    put(changed("ELIG-005", "fully_compliant", { by: VIKRAM }));
    await wait(10_000);
    await comeBack();
    // Met now, and not moved: only the numbers and the headings say so.
    expect(list().slice(0, 3)).toEqual([
      ["One of these blocks the sign-off", "ELIG-005", "SEC-001"],
      ["Look at this one too", "STAFF-003"],
      ["Two met, each with proof"],
    ]);
    expect(chips()).toEqual(["All 5", "Need you 2", "Block the sign-off 1", "Met 3"]);
    expect(openCodes()).toEqual(["ELIG-005"]);
  });
});

describe("a long list", () => {
  const LONG = () => [
    answered("SEC-001", "non_compliant", {
      automated_reasoning_summary: "Your policy keeps access logs for 180 days.",
    }),
    ...met(60),
  ];
  const box = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Find a requirement" });

  it.each([
    [59, false],
    [60, true],
  ])("of %i met ones and one more: the search is there: %s", async (count, isThere) => {
    serve(answered("SEC-001", "non_compliant"), ...met(count));
    await show();
    expect(screen.queryByRole("searchbox") !== null).toBe(isThere);
    expect(noButton("Jump to") !== null).toBe(isThere);
  });

  it("finds in what TenderOS says too, with no request", async () => {
    serve(...LONG());
    await show();
    const before = reads();
    await type("Find a requirement", "access logs");
    await settle();
    expect(list()).toEqual([["This one blocks the sign-off", "SEC-001"]]);
    const found = [...row("SEC-001").querySelectorAll("mark")].map((one) => one.textContent);
    expect(found).toEqual(["access", "logs"]);
    expect(chips()).toEqual(["All 1", "Need you 1", "Block the sign-off 1", "Met 0"]);
    expect(reads()).toEqual(before);
  });

  it("never leaves out the word that was found, in a long reason of a closed row", async () => {
    const first = "The first sentence of it is there in a closed row, as long as it is short.";
    const more = "Another follows it and says somewhat more of the same, and then one more. ";
    const last = "At its very end it speaks of a crane.";
    serve(
      answered("TECH-001", "fully_compliant", {
        automated_reasoning_summary: `${first} ${more.repeat(3)}${last}`,
      }),
      ...met(61, "SUB"),
      answered("SEC-001", "non_compliant"),
    );
    await show();
    expect(row("TECH-001")).toHaveTextContent(first);
    expect(row("TECH-001")).not.toHaveTextContent("crane");
    await type("Find a requirement", "crane");
    await settle();
    expect(row("TECH-001")).toHaveTextContent(last);
  });

  it("says that nothing was found in the list's place, with the way back", async () => {
    serve(...LONG());
    await show();
    await type("Find a requirement", "submarine");
    await settle();
    expect(
      screen.getByRole("heading", { level: 2, name: "No requirement says “submarine”." }),
    ).toBeInTheDocument();
    expect(document.querySelector(".requirement-list")).toBeNull();
    box().focus();
    await key("Escape");
    expect(list()[0]).toEqual(["This one blocks the sign-off", "SEC-001"]);
    expect(openCodes()).toEqual(["SEC-001"]);
  });

  it("“Jump to” has every heading, the met ones as one and then by group", async () => {
    serve(...LONG(), answered("ELIG-001"));
    await show();
    await press("Jump to");
    const lines = [...document.querySelectorAll(".jump-to__panel button, .jump-to__panel a")];
    expect(lines.map((one) => one.textContent)).toEqual([
      "This one blocks the sign-off 1",
      "Met, each with proof 61",
      "Who may bid 1",
      "The work itself 60",
    ]);
    await press(lines[3] as HTMLElement);
    expect(focused()).toBe(screen.getByRole("heading", { level: 3, name: "The work itself" }));
  });
});

describe("somebody who may only look", () => {
  it("has the same list and sheets, the names of who can decide, and no button to change it", async () => {
    serve(...MIXED());
    served.gates = [
      openCompliance({
        can_decide: false,
        deciders: [
          { user_id: ASHA.id, display_name: ASHA.name },
          { user_id: VIKRAM.id, display_name: VIKRAM.name },
        ] as never,
      }),
    ];
    await show({ role: "commercial_reviewer", name: "Meera Iyer", id: "u-meera" });
    expect(title()).toHaveTextContent("Three answers still need a person.");
    expect(band()).toBeNull();
    expect(lead()).toBe(
      "Two of the five requirements are met, each with proof from your library. Asha Rao or Vikram Menon confirms them.",
    );
    expect(chips()).toEqual(["All 5", "Need a person 3", "Block the sign-off 2", "Met 2"]);
    expect(list()).toHaveLength(5);
    expect(sheet("They ask")).toBeInTheDocument();
    expect(sheet("You have nothing yet")).toHaveTextContent(
      "A bid manager, a solution architect, a talent reviewer or an admin can add to it.",
    );
    expect(bar()).toHaveTextContent(
      "Three still need a person. Waiting on Asha Rao or Vikram Menon.",
    );
    expect(within(bar()!).queryAllByRole("button")).toEqual([]);
    // It reads one list less: it never asks for a check.
    expect(api.listActiveOperations).not.toHaveBeenCalled();
  });
});

describe("a check that is going", () => {
  const start = async (...pairs: Parameters<typeof serve>) => {
    serve(...pairs);
    served.operations = pairs.map(({ one }) =>
      operation(one.id, { kind: "compliance_check", status: "running" }),
    );
    await show();
  };

  it("is followed to its end: the row says it, the answer is read, and it is read out once", async () => {
    await start(answered("SEC-001", "non_compliant"));
    expect(stateOf("SEC-001")).toBe("Checking");
    expect(rowItem("SEC-001")).toHaveTextContent("TenderOS is checking it.");
    put(answered("SEC-001", "fully_compliant", { updated_at: "2026-12-21T06:20:00.000001Z" }));
    checkIs("r-SEC-001", "succeeded");
    await operationsMoved();
    expect(stateOf("SEC-001")).toBe("Met");
    expect(rowItem("SEC-001")).toHaveTextContent("TenderOS checked it again and says met now.");
    expect(said).toEqual(["SEC-001. TenderOS checked it again and says met now."]);
  });

  it("the first answer of one that had none is put on the page", async () => {
    await start(unchecked("ELIG-001"));
    put(answered("ELIG-001", "partially_compliant"));
    checkIs("r-ELIG-001", "succeeded");
    await operationsMoved();
    expect(stateOf("ELIG-001")).toBe("Partly met");
    expect(said).toEqual(["ELIG-001. TenderOS has checked it and says partly met."]);
  });

  it("one that failed says why, and the answer is as it was", async () => {
    await start(answered("SEC-001", "non_compliant"));
    checkIs("r-SEC-001", "failed", {
      error_code: "MODEL_TIMEOUT",
      error_message: "The check took too long. Try again.",
    });
    await operationsMoved();
    expect(stateOf("SEC-001")).toBe("Not met");
    expect(rowItem("SEC-001")).toHaveTextContent("The check took too long. Try again.");
  });
});

describe("a run while the page is open", () => {
  it("shows no list and no bar while TenderOS checks, and opens the list once it has", async () => {
    served.bid = { ...served.bid, run: CHECKING };
    served.gates = [];
    serve(unchecked("ELIG-001"), unchecked("SEC-001"));
    await show();
    expect(title()).toHaveTextContent("TenderOS is looking for your proof, Asha.");
    expect(document.querySelector(".requirement-list")).toBeNull();
    // Ruled lines where it will be, which a screen reader does not hear of.
    expect(document.querySelector(".reqs__wait")).toHaveAttribute("aria-hidden", "true");
    expect(bar()).toBeNull();
    expect(reads()).toEqual([0, 0]);

    serve(answered("ELIG-001"), answered("SEC-001", "non_compliant"));
    served.bid = { ...served.bid, run: WAITING };
    served.gates = [openCompliance()];
    await wait(10_000);
    await streams[0].message();
    expect(document.querySelector(".reqs__wait")).toBeNull();
    expect(list()[0]).toEqual(["This one blocks the sign-off", "SEC-001"]);
    expect(said).toEqual(["TenderOS has checked the requirements. Asha, one answer needs you."]);
    expect(bar()).toHaveTextContent("One still needs you.");
  });

  it("a colleague who finishes the review is read out once, and the list stays", async () => {
    serve(...MIXED());
    await show();
    served.gates = [
      decidedCompliance("approve", { decided_by: VIKRAM.id, decided_by_name: VIKRAM.name }),
    ];
    served.bid = { ...served.bid, run: TEAM };
    await wait(10_000);
    await streams[0].message();
    expect(title()).toHaveTextContent("The compliance review is finished.");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^The compliance review is finished\. Vikram Menon/);
    expect(list()).toHaveLength(5);
    expect(bar()).toBeNull();
    await comeBack();
    expect(said).toHaveLength(1);
  });

  it("focus goes to the title when what had it is gone", async () => {
    await show();
    row("SEC-001").focus();
    served.bid = { ...served.bid, run: CHECKING };
    served.gates = [decidedCompliance("request_changes")];
    await comeBack();
    expect(document.querySelector(".requirement-list")).toBeNull();
    expect(focused()).toBe(title());
  });

  // jsdom does not scroll: that the page stays is a browser's test.
  it.each([
    ["beside the list", onWideWindow],
    ["in the row", () => {}],
  ])("focus stays with the row when what had it on a sheet %s is gone", async (_where, window) => {
    window();
    serve(answered("TECH-001"), answered("TECH-002"));
    await show();
    api.getComplianceTrace.mockRejectedValueOnce(new ApiError(503, {}));
    await press(row("TECH-002"));
    await press("Try again");
    expect(alerts()).toEqual([]);
    expect(focused()).toBe(row("TECH-002"));

    // A colleague confirms it, and its proof is read again.
    within(sheet("You have"))
      .getByRole("button", { name: /^Open p\. 3/ })
      .focus();
    put(confirmed(answered("TECH-002"), VIKRAM));
    await comeBack();
    expect(row("TECH-002")).toHaveTextContent("confirmed by Vikram Menon");
    expect(focused()).toBe(row("TECH-002"));
  });

  it("what is shown may be old after a failed read, and a press reads it again", async () => {
    await show();
    api.listCompliance.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await comeBack();
    expect(document.querySelector(".reqs__notice")).not.toBeNull();
    expect(list()).toHaveLength(3);
    await press("Check again");
    expect(document.querySelector(".reqs__notice")).toBeNull();
  });
});

describe("a bid whose answers can only be read", () => {
  it.each([
    [
      "signed off",
      { outcome: outcome("signed_off"), run: run({ status: "completed" }) },
      "This bid is signed off.",
    ],
    ["closed", { status: "won" as const }, "Your team won this bid."],
  ])("%s: nothing in it asks for anybody", async (_name, more, says) => {
    served.bid = { ...served.bid, ...more };
    served.gates = [decidedCompliance()];
    serve(...MIXED(), openedAgain("SUB-001", "fully_compliant"));
    await show();
    expect(title()).toHaveTextContent(says);
    expect(bar()).toBeNull();
    expect(chips()).toEqual(["All 6", "Met 3"]);
    expect(list()[0]).toEqual(["These are not met with proof", "ELIG-005", "STAFF-003", "SEC-001"]);
    expect(document.querySelector(".requirement-list")).not.toHaveTextContent(/block|need/i);
    expect(sheet("No proof")).toBeInTheDocument();
    expect(api.listActiveOperations).not.toHaveBeenCalled();
  });
});

describe("the review once more", () => {
  it("says what a sign-off sent back asked for, over the title", async () => {
    const signOff = signOffBackToCompliance("Look at the certificates.");
    served.gates = [
      decidedCompliance(),
      signOff,
      openCompliance({
        gate_id: "g-compliance-2",
        send_back_number: 1,
        reopened_from_gate_id: signOff.gate_id,
        requested_at: "2026-12-21T06:06:00Z",
      }),
    ];
    await show();
    expect(document.querySelector(".reqs__head")).toHaveTextContent(
      "The sign-off was sent back to Compliance by Vikram Menon with this note:",
    );
    expect(document.querySelector(".reqs__head")).toHaveTextContent("Look at the certificates.");
    expect(title()).toHaveTextContent("Asha, one answer needs you.");
  });

  it("an answer whose words changed says who changed them, and shows both answers", async () => {
    serve(
      ...met(1),
      reworded(changed("SEC-001", "fully_compliant"), { by: VIKRAM, answers: true }),
    );
    await show();
    expect(stateOf("SEC-001")).toBe("Look again");
    expect(row("SEC-001")).toHaveTextContent(
      "You said met on 19 Dec, before its words changed. TenderOS says not met for the new words: TenderOS says why of SEC-001.",
    );
    expect(rowItem("SEC-001")).toHaveTextContent("Vikram Menon changed its words today.");
    expect(rowItem("SEC-001")).toHaveTextContent("Your reason: A person says why of SEC-001.");
  });
});

describe("a list of 300", () => {
  it("draws every row, one open, and never two sheets of a kind", async () => {
    serve(answered("SEC-001", "non_compliant"), ...met(299));
    await show();
    expect(document.querySelectorAll(".requirement__row")).toHaveLength(300);
    expect(openCodes()).toEqual(["SEC-001"]);
    expect(document.querySelectorAll(".sheets")).toHaveLength(1);
    // Asked for by its role, a button is looked for among 300 of them.
    const chip = [...document.querySelectorAll('[aria-label="Show"] button')].pop();
    expect(chip).toHaveTextContent("Met 299");
  });

  it("one set aside is on neither side of the count", async () => {
    serve(...met(2), {
      one: requirement("SUB-009", { rejected_at: "2026-12-20T06:00:00Z" }),
      entry: null,
    });
    await show();
    expect(chips()).toEqual(["All 2", "Met 2"]);
  });
});
