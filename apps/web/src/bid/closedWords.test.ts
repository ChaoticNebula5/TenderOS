import { describe, expect, it } from "vitest";
import type {
  BidHistoryEntry,
  BidListItemResponse,
  GateResponse,
  PermissionAction,
} from "../api/client";
import { bid, complianceGate, outcome, run } from "../home/testBids";
import { bidMoment } from "./bidMoment";
import { closedWords } from "./closedWords";
import type { ClosedFacts } from "./closedWords";
import type { ClosedStatus } from "./markedBy";
import { NOT_READ, NOT_READ_AGAIN } from "./packWords";
import { ASHA, GONE, MEERA, entry } from "./testHistory";
import { approvedSignOff, pack } from "./testPack";
import { said } from "./wordParts";

// A bid that has ended: how, who said so and when, what is still here, and the
// buttons that go with it. Read on 2 Feb 2027 at noon in India.

const VIEW = { now: new Date("2027-02-02T06:30:00Z"), viewerZone: "Asia/Kolkata" };
const DUE = "2027-01-08T15:00:00+05:30";

const MANAGER: PermissionAction[] = [
  "create_bid",
  "cancel_workflow_run",
  "build_submission_pack",
  "view_submission_pack",
];

const closedBid = (status: ClosedStatus, overrides: Partial<BidListItemResponse> = {}) =>
  bid({
    id: "b1",
    status,
    submission_due_at: DUE,
    due_time_set: true,
    phase: { number: 3, label: "Submission" },
    run: run({ status: "completed", step: null }),
    outcome: outcome("signed_off", { decided_by_name: "Meera Iyer" }),
    ...overrides,
  });

// Withdrawn while its requirements were being taken out, and the run cancelled.
const EARLY: Partial<BidListItemResponse> = {
  phase: { number: 1, label: "The tender" },
  run: run({ status: "cancelled" }),
  outcome: outcome("cancelled"),
};

interface Given {
  actions?: PermissionAction[];
  name?: string | null;
  entries?: readonly BidHistoryEntry[] | null;
  gates?: readonly GateResponse[] | null;
  pack?: ClosedFacts["pack"];
  waiting?: boolean;
}

function words(
  item: BidListItemResponse,
  {
    actions = MANAGER,
    name = "Asha",
    entries = [],
    gates = null,
    pack: read = { pack: null, failed: false, making: false },
    waiting = false,
  }: Given = {},
) {
  const may = new Set(actions);
  const { moment, holder } = bidMoment(item, may, { sending: false, tasks: null });
  return closedWords(item.status as ClosedStatus, {
    bid: item,
    moment,
    holder,
    actions: may,
    name,
    myId: "u1",
    docs: null,
    gates,
    pack: read,
    history: { waiting, entries },
    signOff: null,
    view: VIEW,
  });
}

const lineOf = (item: BidListItemResponse, given?: Given) => said(words(item, given).line);
const sentenceOf = (item: BidListItemResponse, given?: Given) =>
  words(item, given).sentence.join("");
const buttonsOf = (item: BidListItemResponse, given?: Given) =>
  words(item, given).buttons.map((one) => one.words);

const SENT = entry({ bid_marked_submitted: 1 }, { at: "2027-01-06T05:35:00Z" });
const WON = entry({ bid_marked_won: 1 }, { at: "2027-02-01T04:44:00Z" });
const LOST = entry({ bid_marked_lost: 1 }, { at: "2027-02-01T04:44:00Z" });
const WITHDREW = entry({ bid_marked_withdrawn: 1 }, { at: "2027-01-03T04:35:00Z" });
const OTHERS: PermissionAction[] = [];

describe("submitted", () => {
  const item = closedBid("submitted");

  it("says it is in, who said so, and asks for the buyer's answer", () => {
    expect(lineOf(item, { entries: [SENT] })).toBe("This bid is in, Asha.");
    expect(sentenceOf(item, { entries: [SENT] })).toBe(
      "You marked it submitted on 6 Jan at 11:05, two days before the deadline. When the buyer decides, say how it went.",
    );
    expect(words(item).buttons).toEqual([
      { kind: "act", words: "We won", primary: false, act: "mark_won" },
      { kind: "act", words: "We lost", primary: false, act: "mark_lost" },
      {
        kind: "act",
        words: "Marked by mistake? Reopen it",
        primary: false,
        text: true,
        act: "reopen",
      },
    ]);
  });

  it("asks nothing of a person who cannot answer", () => {
    const given = { actions: OTHERS, entries: [{ ...SENT, actor: MEERA }] };
    expect(lineOf(item, given)).toBe("This bid is in, Asha.");
    expect(sentenceOf(item, given)).toBe(
      "Meera Iyer marked it submitted on 6 Jan at 11:05, two days before the deadline.",
    );
    expect(buttonsOf(item, given)).toEqual([]);
  });

  it("says less when the history does not have it", () => {
    for (const entries of [null, [], [WON]]) {
      expect(sentenceOf(item, { entries, name: null })).toBe(
        "This bid was submitted. When the buyer decides, say how it went.",
      );
    }
    expect(lineOf(item, { name: null })).toBe("This bid is in.");
    expect(sentenceOf(item, { entries: [{ ...SENT, actor: GONE }], actions: OTHERS })).toBe(
      "It was marked submitted on 6 Jan at 11:05, two days before the deadline.",
    );
  });
});

describe("won", () => {
  const item = closedBid("won");
  const HELD = { pack: pack(), failed: false, making: false };

  it("has the win in the band, for everybody", () => {
    for (const given of [{}, { actions: OTHERS }, { name: null }]) {
      expect(words(item, given).line).toEqual({
        before: "Your team ",
        marked: "won this one",
        after: ".",
      });
    }
  });

  it("says who, when it was sent in, and what stays", () => {
    expect(sentenceOf(item, { entries: [WON, SENT], pack: HELD })).toBe(
      "You marked it won on 1 Feb at 10:14. It was marked submitted on 6 Jan, two days before the deadline. Its proposal and its pack stay here.",
    );
    expect(buttonsOf(item, { pack: HELD })).toEqual([
      "Read the proposal",
      "Download the pack",
      "Marked by mistake? Change it",
    ]);
  });

  it("does not say when it was sent in once it was opened again after that", () => {
    const reopened = entry({ bid_reopened: 1 }, { at: "2027-01-07T05:35:00Z" });
    expect(sentenceOf(item, { entries: [WON, reopened, SENT] })).toBe(
      "You marked it won on 1 Feb at 10:14. Its proposal stays here.",
    );
    const days = entry(
      { bid_marked_submitted: 1, bid_details_edited: 1 },
      { first_at: "2027-01-06T18:29:00Z", at: "2027-01-06T18:31:00Z" },
    );
    expect(sentenceOf(item, { entries: [WON, days] })).toBe(
      "You marked it won on 1 Feb at 10:14. Its proposal stays here.",
    );
  });

  it("names and offers the pack only when there is one, to a role that may see it", () => {
    expect(sentenceOf(item)).toBe("This bid was won. Its proposal stays here.");
    expect(buttonsOf(item)).toEqual(["Read the proposal", "Marked by mistake? Change it"]);
    const others = { actions: OTHERS, pack: HELD };
    expect(sentenceOf(item, others)).toBe("This bid was won. Its proposal stays here.");
    expect(buttonsOf(item, others)).toEqual(["Read the proposal"]);
  });

  it("says when the pack could not be read, to a role that may see it", () => {
    const failed = { pack: undefined, failed: true, making: false };
    expect(words(item, { pack: failed }).unread).toBe(NOT_READ);
    expect(words(item, { pack: { ...HELD, failed: true } }).unread).toBe(NOT_READ_AGAIN);
    expect(words(item, { pack: failed, actions: OTHERS }).unread).toBeNull();
    expect(words(item, { pack: HELD }).unread).toBeNull();
  });

  it("names nothing it does not have", () => {
    const bare = closedBid("won", { ...EARLY, run: null, outcome: null });
    expect(sentenceOf(bare)).toBe("This bid was won. Everything on it is still here.");
    expect(buttonsOf(bare)).toEqual(["Marked by mistake? Change it"]);
  });
});

describe("lost", () => {
  it("says what stays for the next one", () => {
    const item = closedBid("lost");
    expect(words(item).line).toEqual({
      before: "Not this time, Asha.",
      marked: null,
      after: "",
    });
    expect(sentenceOf(item, { entries: [LOST] })).toBe(
      "You marked it lost on 1 Feb at 10:14. Its answers, its team and its proposal stay here, for when a tender like it comes up.",
    );
    expect(buttonsOf(item)).toEqual([
      "Read the proposal",
      "See the answers",
      "Marked by mistake? Change it",
    ]);
    expect(buttonsOf(item, { actions: OTHERS })).toEqual(["Read the proposal", "See the answers"]);
    expect(lineOf(item, { name: null })).toBe("Not this time.");
  });

  it("names the answers alone when the run ended at the compliance review", () => {
    const item = closedBid("lost", {
      phase: { number: 2, label: "Our response" },
      run: run({ status: "failed", step: "awaiting_compliance_review" }),
      outcome: outcome("failed"),
    });
    expect(sentenceOf(item)).toBe(
      "This bid was lost. Its answers stay here, for when a tender like it comes up.",
    );
    expect(buttonsOf(item)).toEqual(["See the answers", "Marked by mistake? Change it"]);
  });

  it("names nothing on a bid that never had a run", () => {
    const item = closedBid("lost", { ...EARLY, run: null, outcome: null });
    expect(sentenceOf(item)).toBe("This bid was lost. Everything on it is still here.");
  });
});

describe("withdrawn", () => {
  const item = closedBid("withdrawn", EARLY);

  it("is this person's own step back", () => {
    const given = { entries: [WITHDREW] };
    expect(lineOf(item, given)).toBe("You stepped back from this one, Asha.");
    expect(lineOf(item, { ...given, name: null })).toBe("You stepped back from this one.");
    expect(sentenceOf(item, given)).toBe(
      "You withdrew it on 3 Jan at 10:05, five days before its deadline. Everything on it is still here. You can open it again, and it then needs a new run.",
    );
    expect(buttonsOf(item, given)).toEqual(["Open the bid again"]);
  });

  it("is said without 'you' to everybody else", () => {
    const given = { actions: OTHERS, entries: [{ ...WITHDREW, actor: MEERA }] };
    expect(lineOf(item, given)).toBe("This bid was withdrawn.");
    expect(sentenceOf(item, given)).toBe(
      "Meera Iyer withdrew it on 3 Jan at 10:05, five days before its deadline. Everything on it is still here.",
    );
    expect(buttonsOf(item, given)).toEqual([]);
  });

  it("says the line alone when the history does not have it", () => {
    expect(lineOf(item, { entries: null })).toBe("This bid was withdrawn.");
    expect(sentenceOf(item, { entries: null, actions: OTHERS })).toBe(
      "Everything on it is still here.",
    );
  });

  it("needs a new run only when its last one ended without a sign-off", () => {
    const again = "You can open it again.";
    const ends = (overrides: Partial<BidListItemResponse>) =>
      sentenceOf(closedBid("withdrawn", { ...EARLY, ...overrides }));
    expect(ends({})).toContain("and it then needs a new run.");
    // Never had one, has one going, and was signed off.
    expect(ends({ run: null, outcome: null })).toMatch(new RegExp(`${again}$`));
    expect(ends({ run: run(), outcome: null })).toMatch(new RegExp(`${again}$`));
    expect(ends({ run: run({ status: "completed" }), outcome: outcome("signed_off") })).toMatch(
      new RegExp(`${again}$`),
    );
  });

  it("offers the answers once there are any", () => {
    const checked = closedBid("withdrawn", {
      ...EARLY,
      run: run({ status: "cancelled", step: "awaiting_compliance_review" }),
    });
    expect(buttonsOf(checked)).toEqual(["Open the bid again", "See the answers"]);
    expect(buttonsOf(checked, { actions: OTHERS })).toEqual(["See the answers"]);
  });
});

describe("whatever it was closed as", () => {
  const all: ClosedStatus[] = ["submitted", "won", "lost", "withdrawn"];

  it.each(all)("%s waits for its history", (status) => {
    expect(words(closedBid(status), { waiting: true, entries: null }).waiting).toBe(true);
    expect(words(closedBid(status)).waiting).toBe(false);
  });

  it.each(all)("%s says a run that is still going, and offers to cancel it", (status) => {
    const going = closedBid(status, { run: run(), outcome: null });
    expect(words(going).still).toBe("Its run is still going.");
    expect(words(going).cancel).toEqual({ started: null });
    const waiting = closedBid(status, {
      run: run({ status: "waiting_for_human" }),
      outcome: null,
      open_gate: complianceGate(),
    });
    expect(words(waiting).still).toBe("Its run is still open: it waits at the compliance review.");
    // Everybody is told; only a role that may cancel has the button.
    expect(words(waiting, { actions: OTHERS })).toMatchObject({
      still: "Its run is still open: it waits at the compliance review.",
      cancel: null,
    });
    expect(words(closedBid(status))).toMatchObject({ still: null, cancel: null });
  });

  it.each(all)("%s has the band only for a win, and no primary button", (status) => {
    const now = words(closedBid(status), {
      entries: [WON, LOST, SENT, WITHDREW],
      gates: [approvedSignOff()],
    });
    expect(now.line.marked === null).toBe(status !== "won");
    expect(now.buttons.some((button) => button.primary)).toBe(false);
  });

  it("knows a draft from the reviews when the phase went back in a redo", () => {
    const item = closedBid("lost", {
      phase: { number: 2, label: "Our response" },
      run: run({ status: "cancelled", step: "running_specialists" }),
      outcome: outcome("cancelled"),
    });
    expect(buttonsOf(item, { gates: [] })).not.toContain("Read the proposal");
    expect(
      buttonsOf(item, { gates: [approvedSignOff({ status: "changes_requested" })] }),
    ).toContain("Read the proposal");
  });

  it("credits the person who did it, whoever looks", () => {
    const item = closedBid("won");
    const theirs = { ...WON, actor: { ...ASHA, user_id: "u7" } };
    expect(sentenceOf(item, { entries: [theirs] })).toMatch(/^Asha Rao marked it won/);
  });
});
