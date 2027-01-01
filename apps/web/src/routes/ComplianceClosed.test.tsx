import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import {
  ACCOUNTS,
  CITED,
  GUARANTEE,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  VIKRAM,
  WHO_ANSWERS,
  answered,
  changed,
  confirmed,
  decidedCompliance,
  met,
  openedAgain,
  paper,
  reworded,
  unchecked,
  withoutProof,
  wroteAfter,
} from "../compliance/testCompliance";
import type { Pair } from "../compliance/testCompliance";
import {
  acts,
  checkIs,
  checkedAgain,
  list,
  papersAre,
  serve,
  show,
  startCompliance,
} from "../compliance/testPage";
import { run } from "../home/testBids";
import {
  actsOf,
  bar,
  button,
  comeBack,
  endPage,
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
  title,
  type,
  wait,
} from "../requirements/testPage";

// The Compliance page of somebody who confirms answers and may not open money
// papers: a solution architect. TenderOS read such a paper for some of the answers,
// so those are closed to them (compliance/closedAnswers.ts). They are never sent to
// one, nothing is ever sent for one, and nothing is offered that the api would
// refuse. The api in front of it refuses as the real one does (testPage.tsx), also
// when a paper's kind is corrected after the page was read.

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
const ARCHITECT = { role: "solution_architect" };
const focused = () => document.activeElement;
const notMet = (code: string) => answered(code, "non_compliant");
const shut = (pair: Pair, ...papers: Parameters<typeof wroteAfter>[1][]) =>
  wroteAfter(pair, ...papers);
// Which answers each act was sent for.
const sentFor = () =>
  [api.approveCompliance, api.takeTenderosAnswer, api.patchCompliance]
    .flatMap((one) => one.mock.calls.map(([id]) => id))
    .concat(api.confirmCompliance.mock.calls.flatMap(([, items]) => items.map(({ id }) => id)));
const question = (name: string | RegExp) => screen.queryByRole("group", { name });
const box = () => screen.queryByRole("checkbox");

describe("where the page takes them", () => {
  // The closed ones stand first in the tender's own order.
  const LIST = () => [
    shut(notMet("ELIG-001")),
    notMet("ELIG-002"),
    shut(answered("ELIG-003", "partially_compliant")),
    notMet("ELIG-004"),
    ...met(2),
  ];

  it("opens the first that they can answer, and says how many wait for somebody else", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    expect(openCodes()).toEqual(["ELIG-002"]);
    expect(title()).toHaveTextContent("Asha, two answers need you.");
    expect(lead()).toContain("Two more wait for somebody else: TenderOS read a paper for them");
    expect(bar()).toHaveTextContent("Two still need you, and two wait for somebody else.");
    expect(list().map(([heading, ...codes]) => [heading, codes.length])).toEqual([
      ["These block the sign-off", 2],
      ["These wait for somebody else", 2],
      ["Two met, each with proof", 0],
      ["The work itself", 2],
    ]);
    expect(button(/^Need you/)).toHaveTextContent("2");
    expect(button(/^Block the sign-off/)).toHaveTextContent("3");
  });

  it("goes on to the next of theirs, and then to the title, past every closed one", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    await press("Confirm it is not met");
    expect(openCodes()).toEqual(["ELIG-004"]);
    expect(focused()).toBe(row("ELIG-004"));
    await press("Confirm it is not met");
    expect(said).toEqual([
      "Confirmed. One still needs you, and two wait for somebody else.",
      "Confirmed. Nothing else needs you. Two wait for somebody else.",
    ]);
    expect(focused()).toBe(title());
    expect(title()).toHaveTextContent("Asha, two answers wait for somebody else.");
    expect(lead()).toContain(`${WHO_ANSWERS} can answer them.`);
    expect(sentFor()).toEqual(["a-ELIG-002", "a-ELIG-004"]);
  });

  it("of the met ones goes on to the next that they can confirm", async () => {
    serve(answered("TECH-001"), shut(answered("TECH-002")), answered("TECH-003"));
    await show(ARCHITECT);
    await press("Confirm it is met");
    expect(openCodes()).toEqual(["TECH-003"]);
    await press("Confirm it is met");
    // None is left for them: their own row, as where there is no closed one.
    expect(focused()).toBe(row("TECH-003"));
    expect(sentFor()).toEqual(["a-TECH-001", "a-TECH-003"]);
  });

  it("opens a closed one when nothing else is left, and the review can be finished", async () => {
    serve(...met(2), shut(notMet("ELIG-001"), paper(ACCOUNTS, CITED)));
    await show(ARCHITECT);
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(rowItem("ELIG-001")).toHaveTextContent(
      `This answer rests on ${ACCOUNTS}, which your role cannot open.`,
    );
    expect(rowItem("ELIG-001")).toHaveTextContent(
      `Somebody else has to answer this one. ${WHO_ANSWERS} can.`,
    );
    expect(lead()).toContain("You can still finish the review.");
    expect(noButton("Finish review")).toBeEnabled();
  });

  // All of them have an answer, and two still block: the first of those on the list
  // is not one that they can read.
  it("with nothing left that needs anybody, opens one that blocks and that they can read", async () => {
    serve(shut(confirmed(notMet("ELIG-001"), VIKRAM)), confirmed(notMet("ELIG-002"), VIKRAM));
    await show(ARCHITECT);
    expect(list().map(([, ...codes]) => codes)).toEqual([["ELIG-001", "ELIG-002"]]);
    expect(openCodes()).toEqual(["ELIG-002"]);
  });
});

describe("no button that the api would refuse", () => {
  const again = () => openedAgain("A-1", "fully_compliant", { by: VIKRAM });
  const EVERY: [string, Pair][] = [
    ["met", answered("A-1")],
    ["partly met", answered("A-1", "partially_compliant")],
    ["not met", notMet("A-1")],
    ["no proof", answered("A-1", "evidence_unavailable")],
    ["ask the client", answered("A-1", "clarification_required", { question: "Which year?" })],
    ["confirmed", confirmed(notMet("A-1"), VIKRAM)],
    ["a person's", changed("A-1", "fully_compliant", { by: VIKRAM })],
    ["its proof ran out", withoutProof(answered("A-1"))],
    ["its words changed", reworded(answered("A-1"))],
    ["its words changed and were answered", reworded(answered("A-1"), { answers: true })],
    ["opened again", again()],
  ];
  const SIDES = {
    both: {},
    "the answer in effect": IN_EFFECT_ONLY,
    "TenderOS's latest": LATEST_ONLY,
  };
  const cases = EVERY.flatMap(([name, pair]) =>
    Object.entries(SIDES).map(([side, facts]) => [name, side, shut(pair, paper(ACCOUNTS, facts))]),
  ) as [string, string, Pair][];

  // Each one is pressed, in front of an api that refuses as the real one does.
  it.each(cases)("%s, closed is %s", async (_name, _side, pair) => {
    const decides = /^(Confirm|Keep|Take|Use TenderOS|It is still|There is still|We still)/;
    serve(pair);
    await show(ARCHITECT);
    // Another answer takes both sides, and one of them is closed in each of these.
    expect(noButton("Change the answer")).toBeNull();
    const offered = actsOf("A-1").filter((words) => decides.test(words));
    for (const words of offered) {
      endPage();
      startCompliance();
      serve(pair);
      await show(ARCHITECT);
      await press(words);
      expect(sentFor()).toEqual(["a-A-1"]);
      expect(screen.queryByRole("alert")).toBeNull();
    }
  });

  it("offers what decides nothing: to check again, and to add the proof", async () => {
    serve(shut(answered("ELIG-001", "evidence_unavailable")));
    await show(ARCHITECT);
    expect(actsOf("ELIG-001")).toEqual(["Add the proof"]);
    const sheet = screen.getByRole("group", { name: "You have nothing yet" });
    await press(within(sheet).getByRole("button", { name: "Check it again" }));
    expect(acts()).toEqual({ ...NOTHING, check: 1 });
  });

  it("a check they asked for that comes back closed waits for somebody else", async () => {
    serve(notMet("ELIG-001"), ...met(1));
    await show(ARCHITECT);
    await press("Check it again");
    checkedAgain("a-ELIG-001", "partially_compliant");
    papersAre("a-ELIG-001", paper());
    checkIs(served.all[0].id, "succeeded");
    await operationsMoved();
    expect(rowItem("ELIG-001")).toHaveTextContent(
      `TenderOS read ${ACCOUNTS} for this answer, and your role cannot open it.`,
    );
    expect(title()).toHaveTextContent("Asha, one answer waits for somebody else.");
    expect(actsOf("ELIG-001")).toEqual(["Check it again"]);
  });
});

describe("a paper's kind is corrected after the page was read", () => {
  const LIST = () => [notMet("ELIG-001"), notMet("ELIG-002"), ...met(2)];

  it("the act is refused in words, the answer closes, and nobody loses their place", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    const before = list().map(([, ...codes]) => codes);
    papersAre("a-ELIG-001", paper(ACCOUNTS), paper(GUARANTEE));
    await press("Confirm it is not met");
    expect(acts()).toEqual({ ...NOTHING, approve: 1 });
    expect(within(rowItem("ELIG-001")).getByRole("alert")).toHaveTextContent(
      `Your role cannot open ${ACCOUNTS} and ${GUARANTEE}, which TenderOS read for this answer. So somebody else has to answer it. Nothing was saved.`,
    );
    // Read again by itself: it is closed now, under the same hand, and the row that
    // stands open has the focus that its button had.
    expect(actsOf("ELIG-001")).toEqual(["Check it again"]);
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(focused()).toBe(row("ELIG-001"));
    expect(list().map(([, ...codes]) => codes)).toEqual(before);
    expect(title()).toHaveTextContent("Asha, one answer needs you.");
    expect(rowItem("ELIG-001")).not.toHaveTextContent("TenderOS says why of ELIG-001.");
  });

  it("its proof is read again with it, though its time is the same", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    const reads = () => api.getComplianceTrace.mock.calls.length;
    const before = reads();
    papersAre("a-ELIG-001", paper());
    await press("Confirm it is not met");
    expect(reads()).toBe(before + 1);
  });

  it("the form goes when it cannot be saved, and what was typed can still be read", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    await press("Change the answer");
    await type("Why?", "The letter is on its way.");
    papersAre("a-ELIG-001", paper());
    await press("Save the answer");
    expect(acts()).toEqual({ ...NOTHING, change: 1 });
    expect(question("Change the answer")).toBeNull();
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "What you wrote is not saved: The letter is on its way.",
    );
    expect(within(rowItem("ELIG-001")).getByRole("alert")).toHaveTextContent(/Nothing was saved\./);
    expect(focused()).toBe(row("ELIG-001"));
  });

  it("the same when a read brings it while they write", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    await press("Change the answer");
    await type("Why?", "The letter is on its way.");
    papersAre("a-ELIG-001", paper());
    await wait(11_000);
    await comeBack();
    expect(question("Change the answer")).toBeNull();
    expect(rowItem("ELIG-001")).toHaveTextContent(
      "What you wrote is not saved: The letter is on its way.",
    );
    expect(focused()).toBe(row("ELIG-001"));
    expect(acts()).toEqual(NOTHING);
    // And it opens again, with what was typed, when the kind is put right.
    papersAre("a-ELIG-001");
    await wait(11_000);
    await comeBack();
    expect(screen.getByLabelText("Why?")).toHaveValue("The letter is on its way.");
  });
});

describe("all the met ones at once", () => {
  const LIST = () => [
    ...met(3),
    shut(answered("TECH-004")),
    shut(answered("TECH-005")),
    notMet("SEC-001"),
  ];
  const OPEN = ["a-TECH-001", "a-TECH-002", "a-TECH-003"];

  it("leaves the closed ones out before anything is sent, and says so", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    expect(document.querySelector(".requirement-list")).toHaveTextContent(
      "Nobody has confirmed these yet. Open one to see its proof. Two of them wait for somebody else: TenderOS read a paper for them that your role cannot open.",
    );
    await press("Confirm three of these five");
    expect(question("Confirm three of these five as met?")).toHaveTextContent(
      "Your name goes on each one. You can still change any of them later. The other two stay as they are.",
    );
    await press("Confirm three");
    expect(sentFor()).toEqual(OPEN);
    expect(said).toEqual(["Three are confirmed."]);
    // Two that are closed to them are not "the other two" to confirm.
    expect(noButton(/^Confirm (two|both|the other)/)).toBeNull();
    expect(openCodes()).toEqual(["SEC-001"]);
  });

  it("one that is closed while the question is open is left out by the api, and named", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    await press("Confirm three of these five");
    papersAre("a-TECH-002", paper());
    await press("Confirm three");
    expect(document.querySelector(".confirm-all")?.textContent).toBe(
      "Two are confirmed. TenderOS read a paper for TECH-002 that your role cannot open.",
    );
    expect(sentFor()).toEqual(OPEN);
  });

  it("one that a read closes while the question is open goes out of it", async () => {
    serve(...LIST());
    await show(ARCHITECT);
    await press("Confirm three of these five");
    papersAre("a-TECH-002", paper());
    await wait(10_000);
    await comeBack();
    expect(question("Confirm two of these five as met?")).toHaveTextContent(
      "The other three stay as they are.",
    );
    await press("Confirm two");
    expect(sentFor()).toEqual(["a-TECH-001", "a-TECH-003"]);
  });

  it("is not there when they can confirm fewer than two of them", async () => {
    serve(...met(1), shut(answered("TECH-004")), shut(answered("TECH-005")));
    await show(ARCHITECT);
    expect(noButton(/^Confirm (one|all|two)/)).toBeNull();
  });
});

describe("the box that finishes the review", () => {
  const finish = async () => {
    await press("Finish review");
    return question("Finish the compliance review?")!;
  };
  const decide = () =>
    api.decideGate.mockImplementation(async () => {
      served.gates = [decidedCompliance()];
      served.bid = { ...served.bid, run: run({ status: "running", step: "running_specialists" }) };
      return served.gates[0];
    });

  it("confirms only those they can, and finishes", async () => {
    serve(...met(2), shut(answered("TECH-003")), shut(notMet("ELIG-001")), notMet("ELIG-002"));
    decide();
    await show(ARCHITECT);
    expect(await finish()).toHaveTextContent(
      "One still needs you, and one waits for somebody else. They stay as they are. Two answers still block the sign-off.",
    );
    expect(box()).toHaveAccessibleName(
      "Confirm two of the three met ones too. Nobody has yet. The other one waits for somebody else.",
    );
    await wait(600);
    await act(async () => void fireEvent.click(box()!));
    await settle();
    await press("Finish and move on");
    expect(sentFor()).toEqual(["a-TECH-001", "a-TECH-002"]);
    expect(api.decideGate).toHaveBeenCalledOnce();
    expect(title()).toHaveTextContent("The compliance review is finished.");
    // What they cannot change themselves is not said to be theirs to change.
    expect(lead()).toContain("They can still be changed here");
  });

  it("finishes with nothing but closed ones left", async () => {
    serve(shut(notMet("ELIG-001")), shut(notMet("ELIG-002")));
    decide();
    await show(ARCHITECT);
    expect(await finish()).toHaveTextContent(
      "Two wait for somebody else. They stay as they are. Two answers still block the sign-off. An answer can still be changed later.",
    );
    expect(box()).toBeNull();
    await press("Finish and move on");
    expect(api.decideGate).toHaveBeenCalledOnce();
    expect(sentFor()).toEqual([]);
  });
});

describe("somebody who may open the papers", () => {
  const LIST = () => [notMet("ELIG-001"), answered("ELIG-002", "partially_compliant"), ...met(3)];

  it("is told why a colleague has not confirmed one, and reads and answers as before", async () => {
    serve(...LIST().map((pair) => shut(pair)));
    await show();
    expect(openCodes()).toEqual(["ELIG-001"]);
    expect(rowItem("ELIG-001")).toHaveTextContent("TenderOS says why of ELIG-001.");
    expect(rowItem("ELIG-001")).toHaveTextContent(
      `TenderOS read ${ACCOUNTS} for this answer. A solution architect cannot open it, and so cannot confirm this.`,
    );
    await press("Confirm it is not met");
    expect(openCodes()).toEqual(["ELIG-002"]);
    // It is confirmed, and nobody has to be told who cannot.
    await press(row("ELIG-001"));
    expect(rowItem("ELIG-001")).not.toHaveTextContent("A solution architect cannot open it");
    await press("Confirm all three");
    await press("Confirm all three");
    expect(acts()).toEqual({ ...NOTHING, approve: 1, many: 1 });
  });

  // A paper that nobody's answer was written after changes nothing on any page.
  it("with no money paper behind any answer the page is word for word as it was", async () => {
    const words = async (role: string) => {
      startCompliance();
      serve(...LIST(), unchecked("EXP-001"));
      await show({ role });
      const text = document.querySelector("main")!.textContent!;
      endPage();
      return text;
    };
    const asBidManager = await words("bid_manager");
    expect(asBidManager).not.toMatch(/somebody else|your role|cannot open/i);
    expect(await words("solution_architect")).toBe(asBidManager);
  });
});

// A talent reviewer adds people's papers, and not the capability statement.
describe("somebody who only looks, at an answer with no proof", () => {
  it("is told what they can add, and not what somebody else adds", async () => {
    serve(answered("ELIG-001", "evidence_unavailable"));
    await show({ role: "talent_reviewer" });
    const sheet = screen.getByRole("group", { name: "You have nothing yet" });
    expect(sheet).toHaveTextContent("You can add a résumé or a certificate.");
  });
});
