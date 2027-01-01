import type { BidListItemResponse, GateResponse, RolePermissionsResponse } from "../api/client";
import { whoMay } from "../bid/bidWords";
import { closedLine } from "../bid/closedLine";
import { STEP_PATH, redoSentence } from "../bid/trail";
import { mine, theirs, waitLine } from "../bid/wordParts";
import type { LargeLine, Rich } from "../bid/wordParts";
import { formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { latestGate } from "../gates/latestGate";
import { outcomeWords } from "../gates/outcomeWords";
import { whoConfirms } from "../gates/people";
import { openedAgain } from "../gates/sentBack";
import type { Actions } from "../home/bidState";
import { capital, countWord, waitOnOthers } from "../home/homeWords";
import type { TitleButton, TitleWords } from "../requirementList/ReqsNow";
import {
  blocksSignOff,
  hasNoValidProof,
  isAgain,
  isMetIn,
  needsMe,
  needsPerson,
  waitsForOthers,
} from "./answers";
import type { AnswerRow } from "./answers";
import { isMine, itOrThem, saidWords, whoOf } from "./answerWords";
import { readForThem, whoAnswers } from "./closedAnswerWords";
import { isClosed } from "./closedAnswers";
import { closedMet } from "./confirmMany";
import type { ComplianceGate, PageMoment } from "./pageMoment";
import { wordsChangedBy } from "./rowWords";

// The Compliance page's title, the sentence under it and its button, for each
// moment pageMoment.ts knows.
//
// Four rules run through all of it, and titleWords.test.ts walks every
// combination for them:
// - the band is there only when this person can do the thing now;
// - what "needs you" is what they can answer, and one that is closed to them is
//   said beside it, with who can;
// - "met" here is met with proof that counts, needing nobody: the same rows
//   that stand under that heading in the list;
// - what blocks the sign-off is said by the real reason, which is not always a
//   proof that ran out.

export interface TitleFacts {
  bid: BidListItemResponse;
  moment: PageMoment;
  rows: readonly AnswerRow[];
  // The latest run's reviews.
  gates: readonly GateResponse[];
  actions: Actions;
  // The person's first name; null when they have none.
  name: string | null;
  myId: string | null;
  // The api's role table; null when it is not to hand.
  roles: readonly RolePermissionsResponse[] | null;
  // Those that block are the first group on the page.
  blocksFirst: boolean;
  view?: DateView;
}

// ------------------------------------------------------------ small words

const Word = (count: number) => capital(countWord(count));
const requirements = (count: number) =>
  `${countWord(count)} ${count === 1 ? "requirement" : "requirements"}`;
// "all 38", "both", "the one requirement".
export const allOf = (count: number) =>
  count === 1 ? "the one requirement" : count === 2 ? "both" : `all ${countWord(count)}`;
const blocks = (count: number) => (count === 1 ? "blocks" : "block");

const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

const HOME_SAYS = "Home will say when the next one needs you.";
const NOTHING_HERE = "This bid has no requirements.";

// ------------------------------------------------------------ the counts

export interface Counts {
  all: number;
  met: number;
  // Those that need somebody, and how many of them for which reason.
  need: number;
  unchecked: number;
  again: number;
  // The same for somebody who answers them: their own, and the others, which are
  // closed to them.
  mine: number;
  waiting: number;
  blocks: number;
}

export function countsOf(rows: readonly AnswerRow[]): Counts {
  const count = (is: (row: AnswerRow) => boolean) => rows.filter(is).length;
  return {
    all: rows.length,
    met: count((row) => isMetIn(row, "change")),
    need: count(needsPerson),
    unchecked: count(({ entry }) => entry === null),
    again: count(isAgain),
    mine: count(needsMe),
    waiting: count(waitsForOthers),
    blocks: count(blocksSignOff),
  };
}

// "Three answers still block the sign-off." One that was never checked blocks too,
// and has no answer.
export function blockingWords(rows: readonly AnswerRow[]): string | null {
  const blocking = rows.filter(blocksSignOff);
  if (blocking.length === 0) return null;
  const what = blocking.some(({ entry }) => entry === null) ? "requirement" : "answer";
  return blocking.length === 1
    ? `One ${what} still blocks the sign-off.`
    : `${Word(blocking.length)} ${what}s still block the sign-off.`;
}

// "34 of the 38 requirements are met, each with proof from your library."
function metPart({ all, met }: Counts): string {
  if (met === 0) return `This bid has ${requirements(all)}.`;
  return met === 1
    ? `One of the ${countWord(all)} requirements is met, with proof from your library.`
    : `${Word(met)} of the ${countWord(all)} requirements are met, each with proof from your library.`;
}

// "Three of the other four block the sign-off."
function blockingPart(counts: Counts): string {
  const others = counts.all - counts.met;
  const count = counts.blocks;
  if (counts.met === 0) {
    if (others === 1)
      return count === 1 ? "It blocks the sign-off." : "It does not block the sign-off.";
    const which =
      count === 0 ? "None" : count < others ? Word(count) : others === 2 ? "Both" : "All";
    return `${which} of them ${count === 0 ? "blocks" : blocks(count)} the sign-off.`;
  }
  if (others === 1) {
    return `The other one ${count === 1 ? "blocks" : "does not block"} the sign-off.`;
  }
  if (others === 2) {
    const which = ["Neither", "One", "Both"][count];
    return `${which} of the other two ${count === 2 ? "block" : "blocks"} the sign-off.`;
  }
  const which = count === 0 ? "None" : count === others ? "All" : Word(count);
  return `${which} of the other ${countWord(others)} ${count === 0 ? "blocks" : blocks(count)} the sign-off.`;
}

// ------------------------------------------------------------ the title

const GO_TO_BID = (bid: BidListItemResponse, primary = false): TitleButton => ({
  words: "Go to the bid",
  to: `/tenders/${bid.id}`,
  primary,
});

const BASE = { before: null, note: null, saysWho: false, button: null };

export function titleWords(facts: TitleFacts): TitleWords {
  const { bid, moment, rows } = facts;
  const goToBid = GO_TO_BID(bid);
  switch (moment.is) {
    case "closed":
      return {
        ...BASE,
        line: theirs(closedLine(bid.status)),
        lead: ["The bid is closed, so nothing here can be changed."],
      };

    case "signed_off":
      return {
        ...BASE,
        line: theirs("This bid is signed off."),
        lead: [
          rows.length === 0
            ? "No requirement is left on its list, so there are no answers to show."
            : "These are its answers as they are now. They cannot be changed after the sign-off.",
        ],
      };

    case "held":
      return {
        ...BASE,
        line: theirs("This bid has reached its spend cap."),
        lead: ["Somebody has to decide whether the run goes on. The bid's page says who."],
        button: goToBid,
      };

    case "checking":
      return { ...BASE, ...checkingWords(facts, moment.again) };

    case "before":
    case "before_again":
      return { ...BASE, ...beforeWords(facts) };

    case "not_opened":
      return {
        ...BASE,
        line: theirs("The review did not open."),
        lead: [
          "The last run ended before this review could open. The bid's page says what happened.",
        ],
        button: goToBid,
      };

    case "lapsed":
      return {
        ...BASE,
        line: theirs("This review is closed."),
        lead: ["The run ended before anybody had decided it. The bid's page says how."],
        button: goToBid,
      };

    case "between":
      return {
        ...BASE,
        line: theirs("TenderOS carries on with this bid."),
        lead: [HOME_SAYS],
        button: { words: "Back to Home", to: "/", primary: false },
      };

    case "open":
      return {
        ...BASE,
        ...openWords(facts, moment.gate),
        before: openedAgain(facts.gates, moment.gate, facts.myId, "Compliance"),
      };

    case "decided":
      return { ...BASE, ...decidedWords(facts, moment.gate, moment.runIsGoing) };
  }
}

type Said = Pick<TitleWords, "line" | "lead"> & Partial<TitleWords>;

const mayAnswer = ({ actions }: TitleFacts) => actions.has("approve_compliance");

// ------------------------------------------------------------ before the answers

function beforeWords(facts: TitleFacts): Said {
  const { bid, moment, gates, actions, name } = facts;
  const isAsked = latestGate(gates, "requirement_review")?.status === "pending";
  const button: TitleButton = isAsked
    ? {
        words: "Go to the requirements",
        to: `/tenders/${bid.id}/${STEP_PATH.requirements}`,
        primary: actions.has("review_requirements"),
      }
    : GO_TO_BID(bid);
  if (moment.is === "before_again") {
    return {
      line: theirs("These answers are from before."),
      lead: [
        isAsked
          ? "The requirements are open again. Once they are confirmed, TenderOS checks every one of them again."
          : "TenderOS is reading the tender again. Once the requirements are confirmed, it checks every one of them again.",
      ],
      button,
    };
  }
  return {
    line: theirs(
      mayAnswer(facts) && name !== null
        ? `${name}, nothing is checked yet.`
        : "Nothing is checked yet.",
    ),
    lead: [
      "Once the requirements are confirmed, TenderOS looks through your library for proof of each one and shows you what is missing.",
    ],
    button,
  };
}

function checkingWords(facts: TitleFacts, again: GateResponse | null): Said {
  const { bid, rows, gates, name, myId, view } = facts;
  if (again === null) {
    return {
      line: theirs(
        mayAnswer(facts) && name !== null
          ? `TenderOS is looking for your proof, ${name}.`
          : "TenderOS is looking for your proof.",
      ),
      lead: [
        "It checks each requirement against your library. You can close this page. Home will say when it is your move.",
      ],
    };
  }
  const isFromSignOff = again.gate_type === "final_readiness";
  const isTheirs = myId !== null && again.decided_by === myId;
  const note = outcomeWords(again, myId)?.note ?? null;
  // A sign-off sent back to the requirements opens this review too, and its
  // note is for those.
  const isNoteHere = !isFromSignOff || again.decision_payload?.send_back_to === "compliance";
  return {
    line: theirs(
      rows.length === 0
        ? "TenderOS is checking again."
        : `TenderOS is checking ${allOf(rows.length)} again.`,
    ),
    lead: [
      join(
        isFromSignOff && redoSentence(bid, "working", gates, view),
        isNoteHere &&
          note?.label != null &&
          `It checks ${rows.length === 1 ? "it" : "them"} with ${isTheirs ? "your" : "the"} note.`,
        isTheirs
          ? "The answers you changed stay as you left them, and this review opens again when it is done."
          : "The answers somebody changed stay as they were left, and this review opens again when it is done.",
      ),
    ],
    note: isFromSignOff && isNoteHere ? note : null,
  };
}

// ------------------------------------------------------------ the review is open

function openWords(facts: TitleFacts, gate: ComplianceGate): Said {
  const { bid, rows, name } = facts;
  const may = mayAnswer(facts);
  const counts = countsOf(rows);
  if (counts.all === 0) {
    return {
      line: theirs(NOTHING_HERE),
      lead: ["There is nothing to check.", may ? " Finish the review when you are ready." : ""],
      button: {
        words: "Go to the requirements",
        to: `/tenders/${bid.id}/${STEP_PATH.requirements}`,
        primary: false,
      },
    };
  }
  if (counts.need > 0) {
    return may && counts.mine === 0
      ? waitWords(facts, "You can still finish the review.")
      : needWords(facts, counts, gate.deciders ?? []);
  }
  if (counts.met === counts.all) return allMetWords(facts, counts);

  const others = rows.filter((row) => !isMetIn(row, "change"));
  const byMe = others.every(({ entry }) => isMine(entry!.last_decision, facts));
  if (may && byMe) {
    return {
      line: mine(name, "", "you have been through all of them"),
      lead:
        counts.blocks === 0
          ? ["None of them blocks the sign-off. Finish the review when you are ready."]
          : [
              { b: `${Word(counts.blocks)} still ${blocks(counts.blocks)} the sign-off.` },
              ` ${finishAndComeBack(rows)}`,
            ],
    };
  }
  if (counts.blocks > 0) {
    const still = `${countWord(counts.blocks)} still ${blocks(counts.blocks)} the sign-off`;
    return {
      line: may
        ? mine(name, "nothing needs you, but ", still)
        : theirs(`Nothing is left to answer, but ${still}.`),
      lead: [join(whyItBlocks(facts), may && finishAndComeBack(rows))],
    };
  }
  return {
    line: may
      ? mine(name, "", "the review needs your yes")
      : theirs("The review is waiting for a yes."),
    lead: [
      counts.met === 0
        ? `${metPart(counts)} ${blockingPart(counts)}`
        : `${Word(counts.met)} of the ${countWord(counts.all)} ${counts.met === 1 ? "is met, with proof" : "are met, each with proof"}. ${blockingPart(counts)}`,
    ],
  };
}

// The ones that block, one of which they cannot come back to.
const isBlockerClosed = (rows: readonly AnswerRow[]) =>
  rows.some((row) => blocksSignOff(row) && isClosed(row.entry));

function finishAndComeBack(rows: readonly AnswerRow[]): string {
  if (isBlockerClosed(rows)) return "Finish the review when you are ready.";
  const count = rows.filter(blocksSignOff).length;
  return `Finish the review when you are ready, and come back to ${itOrThem(count)} later.`;
}

function allMetWords(facts: TitleFacts, { all }: Counts): Said {
  const { rows, name } = facts;
  const may = mayAnswer(facts);
  const left = rows.filter(({ entry }) => !entry!.human_approved).length;
  const needsYes = mine(name, "", "the review needs your yes");
  const words = `${allOf(all)} ${all === 1 ? "is" : "are"} met`;
  if (left === 0) {
    return {
      line: may ? needsYes : theirs("The review is waiting for a yes."),
      lead: [`${capital(words)} and confirmed.`],
    };
  }
  const closed = may ? closedMet(rows) : [];
  if (closed.length > 0) {
    const waiting = `${waitOnOthers(closed.length)}: ${readForThem(closed)}.`;
    return closed.length === left
      ? { line: needsYes, lead: [`${capital(words)}. ${nobodyHas(left, all)} ${waiting}`] }
      : { line: mine(name, "", words), lead: [someAreClosed(left, closed.length, all), waiting] };
  }
  const proof = `${all === 1 ? "It" : "Each"} has proof from your library.`;
  const which =
    left < all
      ? left === 1
        ? "the other one"
        : `the other ${countWord(left)}`
      : all === 1
        ? "it"
        : "them";
  return {
    line: may ? mine(name, "", words) : theirs(`${capital(words)}.`),
    lead: [may ? `${proof} Confirm ${which} below, or finish the review.` : proof],
  };
}

// Before "wait for somebody else", when that is so of all that nobody has confirmed.
function nobodyHas(left: number, all: number): string {
  if (left < all) return `${Word(left)} that nobody has confirmed`;
  return left === 1 ? "Nobody has confirmed it, and it" : "Nobody has confirmed them, and they";
}

// The same, when this person can confirm the rest.
function someAreClosed(left: number, closed: number, all: number): string {
  const own = countWord(left - closed);
  const proof = "Each has proof from your library.";
  return left < all
    ? `${proof} Confirm ${own} of the other ${countWord(left)} below, or finish the review. ${Word(closed)} `
    : `${proof} Confirm ${own} of them below, or finish the review. The other ${closed === 1 ? "one" : countWord(closed)} `;
}

// Why one still blocks, though nobody has to look at it.
function whyItBlocks(facts: TitleFacts): string {
  const blocking = facts.rows.filter(blocksSignOff);
  if (blocking.length > 1) {
    // A group that was settled while the page is open can still stand over them.
    return facts.blocksFirst
      ? "They are the first on the list."
      : "Press “Block the sign-off” to see them.";
  }
  const [{ one, entry }] = blocking;
  const code = one.display_code;
  if (hasNoValidProof({ entry })) return `There is no proof that counts behind ${code}.`;
  const { last_decision: last, status } = entry!;
  // It needs nobody, so somebody has said yes to it.
  const who = `${whoOf(last, facts)} ${last?.what === "changed" ? "answered" : "confirmed"} that`;
  switch (status) {
    case "evidence_unavailable":
      return `${who} there is no proof for ${code}.`;
    case "clarification_required":
      return `${who} the client has to be asked about ${code}.`;
    case "non_compliant":
      return `${who} ${code} is not met.`;
    default:
      return `${code} is answered ${saidWords(status)}.`;
  }
}

// ------------------------------------------------------------ some need a person

type Deciders = Parameters<typeof whoConfirms>[0];

function needWords(facts: TitleFacts, counts: Counts, deciders: Deciders): Said {
  const may = mayAnswer(facts);
  // Somebody who answers them is asked for their own, and the others stand beside.
  const asked = facts.rows.filter(may ? needsMe : needsPerson);
  const own = { ...counts, need: asked.length, again: asked.filter(isAgain).length };
  return {
    line: needLine(own, may, facts.name),
    lead: [
      ...needLead(facts, own, asked),
      may ? othersWait(facts) : confirms(facts, deciders, asked),
    ],
  };
}

// " Two more wait for somebody else: TenderOS read papers for them that your role
// cannot open. A bid manager, an approver or an admin can answer them."
function othersWait(facts: TitleFacts): string {
  const waiting = facts.rows.filter(waitsForOthers);
  const count = waiting.length;
  return count === 0
    ? ""
    : ` ${Word(count)} more ${waitOnOthers(count)}: ${readForThem(waiting)}.${canAnswer(facts, count)}`;
}

function canAnswer({ roles }: TitleFacts, count: number): string {
  const who = whoAnswers(roles);
  return who === null ? "" : ` ${who} can answer ${itOrThem(count)}.`;
}

// Nothing is left that this person can answer, and some wait for a colleague. So
// nothing is in the band. `then`: what they can still do.
function waitWords(facts: TitleFacts, then: string | null): Said {
  const waiting = facts.rows.filter(waitsForOthers);
  const count = waiting.length;
  const block = whetherTheyBlock(waiting, facts.rows);
  return {
    line: waitLine(facts.name, count),
    lead: [
      `${readForThem(waiting)}.${canAnswer(facts, count)}`,
      ...(block === null ? [] : [" ", { b: block }]),
      ...(then === null ? [] : [` ${then}`]),
    ],
  };
}

function whetherTheyBlock(
  waiting: readonly AnswerRow[],
  rows: readonly AnswerRow[],
): string | null {
  const count = waiting.filter(blocksSignOff).length;
  // Some that nobody has to look at do too, and the number is of all of them.
  if (rows.filter(blocksSignOff).length > count) return blockingWords(rows);
  if (count === 0) return null;
  if (waiting.length === 1) return "It blocks the sign-off.";
  const which =
    count < waiting.length ? `${Word(count)} of them` : count === 2 ? "Both" : "All of them";
  return `${which} ${blocks(count)} the sign-off.`;
}

function needLine(counts: Counts, may: boolean, name: string | null): LargeLine {
  const { need, unchecked, again } = counts;
  const say = (yours: string, theirsToo: string) =>
    may ? mine(name, "", yours) : theirs(`${capital(theirsToo)}.`);
  if (unchecked === need) {
    const words = `${requirements(need)} ${need === 1 ? "was" : "were"} not checked`;
    return say(words, words);
  }
  const needs = need === 1 ? "needs" : "need";
  if (again === need) {
    const words = `${countWord(need)} ${need === 1 ? "answer" : "answers"} ${needs}`;
    return say(`${words} you again`, `${words} a person again`);
  }
  const what =
    unchecked > 0 ? requirements(need) : `${countWord(need)} ${need === 1 ? "answer" : "answers"}`;
  return say(`${what} ${needs} you`, `${what} still ${needs} a person`);
}

function needLead(facts: TitleFacts, counts: Counts, asked: readonly AnswerRow[]): Rich {
  const { need, unchecked, again } = counts;
  if (unchecked === need) return uncheckedLead(facts, counts);
  if (again === need) return againLead(facts, asked);
  const says = blockingPart(counts);
  // Somebody who may only look is told who can do it, and the chips count the rest.
  if (!mayAnswer(facts)) return [metPart(counts)];
  return [`${metPart(counts)} `, counts.blocks === 0 ? says : { b: says }];
}

// " Asha Rao or Vikram Menon confirms them.", for somebody who may not. One of those
// who finish the review may not open the money papers, and cannot answer what was
// written after reading one. So of those it says which roles can.
function confirms(facts: TitleFacts, deciders: Deciders, asked: readonly AnswerRow[]): string {
  const { roles, myId } = facts;
  const may = whoMay(roles, "approve_compliance");
  const says = whoConfirms(deciders, myId, may, asked.length);
  const confirm = says === null ? "" : ` ${says}`;
  const count = asked.filter(({ entry }) => entry !== null && entry.money_papers.length > 0).length;
  const who = whoAnswers(roles);
  if (count === 0 || who === null || who === may) return confirm;
  const isAll = count === asked.length;
  const has = ` ${who} has to answer ${isAll ? itOrThem(count) : `${countWord(count)} of them`}.`;
  return isAll ? has : `${confirm}${has}`;
}

// "TenderOS checked the other 37. This one is mandatory, so it blocks the
// sign-off."
function uncheckedLead({ rows }: TitleFacts, { all, unchecked }: Counts): Rich {
  const others = all - unchecked;
  const must = rows.filter(({ one, entry }) => entry === null && one.mandatory).length;
  const checked =
    others === 0
      ? "TenderOS has not checked any requirement of this bid."
      : `TenderOS checked the other ${others === 1 ? "one" : countWord(others)}.`;
  const says = uncheckedBlocks(unchecked, must);
  return [`${checked} `, must === 0 ? says : { b: says }];
}

// "This one is mandatory, so it blocks the sign-off."
function uncheckedBlocks(unchecked: number, must: number): string {
  if (unchecked === 1) {
    return `This one is ${must === 1 ? "mandatory, so it blocks" : "optional, so it does not block"} the sign-off.`;
  }
  const these = unchecked === 2 ? "Both" : `All ${countWord(unchecked)}`;
  if (must === unchecked) return `${these} are mandatory, so they block the sign-off.`;
  if (must === 0) return `${these} are optional, so they do not block the sign-off.`;
  return `${Word(must)} of these ${countWord(unchecked)} ${must === 1 ? "is mandatory, and blocks" : "are mandatory, and block"} the sign-off.`;
}

// Why each of them needs somebody once more, when that is all that is left.
function againLead(facts: TitleFacts, again: readonly AnswerRow[]): Rich {
  const until = mayAnswer(facts) ? "until you look" : "until somebody has looked";
  const them = again.length === 1 ? "It blocks" : again.length === 2 ? "Both block" : "They block";
  return [`${whyAgain(again, facts)} `, { b: `${them} the sign-off ${until}.` }];
}

function whyAgain(again: readonly AnswerRow[], facts: TitleFacts): string {
  const changed = again.filter(({ entry }) => entry!.needs_look === "wording_changed");
  const opened = again.filter(({ entry }) => entry!.needs_look === "opened_again");
  if (opened.length === 0) return wordsChanged(changed, facts);
  if (changed.length === 0) return checkedSince(opened);
  const others =
    changed.length === 1
      ? "of the other changed"
      : `of the other ${countWord(changed.length)} changed`;
  const isSame = opened.some(saysTheSame);
  const about = opened.length === 1 ? "one of them" : `${countWord(opened.length)} of them`;
  return isSame
    ? `TenderOS checked ${about} again since, and the words ${others}.`
    : `TenderOS says something else about ${about} now, and the words ${others}.`;
}

const saysTheSame = ({ entry }: AnswerRow) => entry!.automated_status === entry!.status;

function checkedSince(opened: readonly AnswerRow[]): string {
  const same = opened.filter(saysTheSame);
  if (opened.length === 1) {
    return same.length === 1
      ? `TenderOS checked it again since, and says ${saidWords(opened[0].entry!.status)} now too.`
      : "TenderOS checked it again since and says something else now.";
  }
  if (same.length === 0) {
    return "TenderOS checked them again since and says something else about each now.";
  }
  if (same.length === opened.length) {
    return "TenderOS checked them again since, and says the same about each now.";
  }
  return "TenderOS checked them again since, and its answers have changed.";
}

// "Vikram Menon changed the words of a requirement on 21 Dec, after it was
// answered."
function wordsChanged(changed: readonly AnswerRow[], facts: TitleFacts): string {
  if (changed.length > 1) {
    return `The words of ${requirements(changed.length)} changed after they were answered.`;
  }
  const [row] = changed;
  const when = formatWhen(row.entry!.requirement_changed_at, "day", facts.view);
  const who = wordsChangedBy(row, facts);
  return who === null
    ? `The words of a requirement changed ${when}, after it was answered.`
    : `${who} changed the words of a requirement ${when}, after it was answered.`;
}

// ------------------------------------------------------------ after the review

function decidedWords(facts: TitleFacts, gate: ComplianceGate, isGoing: boolean): Said {
  const { bid, rows, gates, myId, view = {} } = facts;
  const goToBid = GO_TO_BID(bid);
  const when = formatWhen(gate.decided_at, "day", view);
  const isTheirs = myId !== null && gate.decided_by === myId;
  const who = isTheirs ? "You" : (gate.decided_by_name ?? "Somebody");

  if (gate.decision_payload?.closed_by === "run_cancelled") {
    return {
      line: theirs("This review is closed."),
      lead: [`Its run was cancelled ${when}.`],
      saysWho: true,
      button: goToBid,
    };
  }
  if (gate.status === "rejected") {
    return {
      line: theirs("This bid is stopped."),
      lead: [`${who} stopped it ${when}. Everything TenderOS found is still here.`],
      saysWho: true,
      button: goToBid,
    };
  }
  // While TenderOS checks again the page is in another moment.
  if (gate.status === "changes_requested") {
    return {
      line: theirs("This review was sent back."),
      lead: [
        isGoing
          ? `TenderOS carries on with this bid. ${HOME_SAYS}`
          : "The run ended before TenderOS had checked again. The bid's page says how.",
      ],
      button: goToBid,
    };
  }

  const counts = countsOf(rows);
  const may = mayAnswer(facts);
  const isAtTheCap = isGoing && bid.run?.step === "awaiting_cost_budget_review";
  const runSays = !isGoing
    ? " The run has ended since, and the bid's page says how."
    : isAtTheCap
      ? " This run has reached its spend cap, and somebody has to decide whether it goes on. The bid's page says who."
      : "";
  // The next step, once its review is there to go to.
  const hasTeam = latestGate(gates, "resource_selection") !== null;
  const button: TitleButton | null =
    runSays !== ""
      ? goToBid
      : hasTeam
        ? {
            words: "Go to the team",
            to: `/tenders/${bid.id}/${STEP_PATH.team}`,
            // Unless a row that needs a person has that button.
            primary: counts.mine === 0 || !may,
          }
        : null;

  // An answer that has to be looked at again is news: it holds up the sign-off.
  if (counts.again > 0 && counts.again === counts.need) {
    const { line, lead } =
      may && counts.mine === 0
        ? waitWords(facts, null)
        : needWords(facts, counts, gate.deciders ?? []);
    return {
      line,
      lead: [...lead, ` The review is finished, and that stands.${runSays}`],
      button,
    };
  }

  const isConfirmed =
    counts.all > 0 && counts.need === 0 && rows.every(({ entry }) => entry!.human_approved);
  return {
    line: theirs(
      isConfirmed
        ? "The answers are confirmed."
        : (outcomeWords(gate, myId)?.title ?? "This review is closed."),
    ),
    lead: [
      `${who} finished it ${when}.`,
      ...(counts.need > 0
        ? [
            " ",
            { b: `${Word(counts.need)} still ${counts.need === 1 ? "needs" : "need"} a person.` },
          ]
        : []),
      " ",
      ...afterwards(counts, may && !isBlockerClosed(rows)),
      runSays,
    ],
    saysWho: true,
    button,
  };
}

// What blocks the sign-off once the review is over, and what can still be done.
// `mayChange`: this person can answer every one of those.
function afterwards({ all, need, blocks: count }: Counts, mayChange: boolean): Rich {
  if (all === 0) return [NOTHING_HERE];
  if (count === 0) return ["None of the answers blocks the sign-off."];
  const it = itOrThem(count);
  const change = mayChange
    ? `You can still change ${it} here`
    : `${count === 1 ? "It" : "They"} can still be changed here`;
  const says = `${Word(count)} ${blocks(count)} the sign-off.`;
  // One thing in heavy type: when somebody still has to look, it is that.
  return [
    need > 0 ? says : { b: says },
    ` ${change}, or an approver waives ${it} at the sign-off.`,
  ];
}
