import type {
  BidListItemResponse,
  BidOpenGate,
  ComplianceReviewSummary,
  DocumentResponse,
  GateResponse,
  GateType,
  PermissionAction,
  RequirementReviewSummary,
  RolePermissionsResponse,
  RunFailureReason,
  TenderStatus,
} from "../api/client";
import type { PillTone } from "../components/ui/Pill";
import type { TallyPart } from "../components/ui/Tally";
import { daysLeft, formatClock, formatDaysLeft, formatDueInFull, formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { roleWords } from "../format/role";
import { formatUsd } from "../format/usd";
import { nameDeciders } from "../gates/people";
import { privateNote } from "../gates/privateNote";
import type { Actions, Holder } from "../home/bidState";
import {
  NEAR_DAYS,
  REVIEW_ACT,
  REVIEW_PLACE,
  STEP_DOING,
  capital,
  countWord,
  reviewThe,
  tallyOf,
  waitOnOthers,
} from "../home/homeWords";
import { aRole } from "../organisation/roleFacts";
import type { Batch } from "../uploads/uploadStore";
import {
  allReplacements,
  cardTitle,
  isFinished,
  startWithout,
  thisRun,
} from "../uploads/uploadWords";
import type { Moment } from "./bidMoment";
import { closedWords } from "./closedWords";
import type { HistoryFacts } from "./closedWords";
import { packWords } from "./packWords";
import type { PackFacts } from "./packWords";
import { RUN_ENDING } from "./runEndings";
import type { SignOffNow } from "./signOffNow";
import {
  STEP_PATH,
  latest,
  liveSummary,
  metForNobody,
  openAgainIn,
  redoSentence,
  whoseAnswers,
} from "./trail";
import type { StepKey } from "./trail";
import { act, link, mine, nothing, plain, recordTime, said, theirs, waitLine } from "./wordParts";
import type { Act, BidButton, LargeLine, Rich } from "./wordParts";

// Every word of the Bid page's second part: the large line, the sentence, the
// buttons, the line under them, and which panel sits beside them with its
// rows. bidMoment.ts decides the case; this file says it, and decides nothing
// about layout. A signed-off bid that this person sends in is said by
// packWords.ts, and a closed one by closedWords.ts. bidWords.test.ts holds
// each sentence.
//
// Three rules run through all of it:
// - the person's first name and the marked words are in the large line only
//   when the move is theirs (a closed bid asks nothing: its line may have the
//   name, and a win has the mark, for everybody);
// - a count up to nine is a word, as in Home's title;
// - nothing is said that some case makes false: a sentence that needs a fact
//   the page does not have is left out, not guessed.

// What the words are made of is in wordParts.ts. The parts of the page take it
// from here, with the words.
export { plain, said };
export type { Act, BidButton, LargeLine, Rich };

export type Panel =
  // Where files are dropped.
  | { kind: "drop" }
  // This tab's files on their way.
  | { kind: "uploads" }
  // The bid's files, one line each.
  | { kind: "files"; title: string; reading: boolean }
  | { kind: "spend" }
  // One row for each review so far.
  | { kind: "standing"; title: string }
  // The sign-off's record, or the note of the reviewer who ended the run.
  | { kind: "record" }
  // Each part of the pack against what was signed off, for a pack that differs.
  | { kind: "against" }
  // "Start with this one", for a review that is this person's.
  | { kind: "start_with"; gateType: GateType }
  | { kind: "none" };

export interface NowWords {
  // What the words rest on has not been read yet (the pack, a closed bid's
  // history, or an open sign-off's report): the page shows its loading lines,
  // so the large line does not change under the reader.
  waiting: boolean;
  line: LargeLine;
  // A pill that starts the sentence: "Run failed".
  pill: { tone: PillTone; words: string } | null;
  // "12 of 30 parts read for requirements", over the bar.
  progress: { done: number; total: number; words: Rich } | null;
  sentence: Rich;
  tally: TallyPart[] | null;
  buttons: BidButton[];
  // Why "Start the run" does nothing yet, beside it, with a link to the
  // documents when that is where it is put right.
  held: { words: string; to: string | null } | null;
  // This tab's files that were not added: they do not hold the start.
  notAdded: string | null;
  under: string | null;
  // The pack, or what blocks the sign-off, could not be read: said beside
  // "Check again".
  unread: string | null;
  // A closed bid's run that is still going, over "Cancel this run".
  still: string | null;
  // "Cancel this run", and "Started at 14:19 today." beside it.
  cancel: { started: string | null } | null;
  panel: Panel;
}

export interface WordFacts {
  bid: BidListItemResponse;
  moment: Moment;
  holder: Holder;
  // In the bid's own organisation.
  actions: Actions;
  // The person's first name; null when they have none.
  name: string | null;
  myId: string | null;
  // Null when not read yet, and when the read failed.
  docs: readonly DocumentResponse[] | null;
  gates: readonly GateResponse[] | null;
  gatesFailed: boolean;
  // The submission pack: read for a signed-off bid that is this person's, and
  // for a won one.
  pack: PackFacts;
  // The bid's newest history, for who closed it and when.
  history: HistoryFacts;
  // What the page knows of an open sign-off; null when none is open.
  signOff: SignOffNow | null;
  // This tab's files to this bid.
  batch: Batch | null;
  // The api's role table; null when not to hand.
  roles: readonly RolePermissionsResponse[] | null;
  view?: DateView;
}

// ------------------------------------------------------------ small words

const word = countWord;
const Word = (count: number) => capital(countWord(count));

// "the document", "both documents", "all three documents".
function allOf(count: number, one: string, many: string): string {
  if (count === 1) return `the ${one}`;
  return count === 2 ? `both ${many}` : `all ${word(count)} ${many}`;
}

// "all three", "both", "it".
const allThem = (count: number) =>
  count === 1 ? "it" : count === 2 ? "both" : `all ${word(count)}`;

// Who holds every one of these actions, from the role table: "A bid manager
// or an admin". Null when the table is not to hand or no role does.
export function whoMay(
  roles: readonly RolePermissionsResponse[] | null,
  ...actions: PermissionAction[]
): string | null {
  if (roles === null) return null;
  const may = roles
    .filter((one) => actions.every((action) => one.actions.includes(action)))
    .map((one) => aRole(one.role));
  if (may.length === 0) return null;
  const last = may.pop()!;
  return capital(may.length > 0 ? `${may.join(", ")} or ${last}` : last);
}

const page = (bid: BidListItemResponse, step: StepKey) => `/tenders/${bid.id}/${STEP_PATH[step]}`;

const at = (value: string | null | undefined, facts: WordFacts) =>
  formatWhen(value, "at", facts.view ?? {});

const since = (value: string | null | undefined, facts: WordFacts) =>
  formatWhen(value, "since", facts.view ?? {});

// ------------------------------------------------------------ the files

// The kinds a role may be refused: the api answers 403 DOCUMENT_RESTRICTED to
// a replace or a remove without the action (apps/api, redaction.py).
const KIND_NEEDS: Readonly<Record<string, PermissionAction>> = {
  pricing_workbook: "view_pricing",
  resume: "view_personal_details",
  employee_master: "view_personal_details",
};

// The action this person lacks for the file; null when they may deal with it.
export function restrictedBy(doc: DocumentResponse, actions: Actions): PermissionAction | null {
  const needs = KIND_NEEDS[doc.doc_type];
  return needs !== undefined && !actions.has(needs) ? needs : null;
}

// Failures that are TenderOS's own: the file is fine, and reading it again
// ("Read it again", on the documents page) is what puts it right.
const OWN_FAILURES: ReadonlySet<string> = new Set([
  "INTERNAL_ERROR",
  "STORAGE_UNAVAILABLE",
  "BEING_READ",
]);

// The api's failure message in two parts, each with the space before it: its
// first sentence, which is the reason, and the rest, which is what to do.
function reasonAndAdvice(message: string | null | undefined): [string, string] {
  const text = message?.trim() ?? "";
  if (text === "") return ["", ""];
  const end = text.indexOf(". ");
  if (end === -1) return [` ${text}`, ""];
  return [` ${text.slice(0, end + 1)}`, ` ${text.slice(end + 2)}`];
}

export const failedDocs = (docs: readonly DocumentResponse[] | null) =>
  (docs ?? []).filter((doc) => doc.parse_status === "failed");

// The failed file the page is about: the first one. When it is put right the
// next takes its place.
export const firstFailed = (docs: readonly DocumentResponse[] | null) =>
  failedDocs(docs)[0] ?? null;

export interface FileLine {
  id: string;
  name: string;
  status: string;
  tone: "quiet" | "ink" | "alarm";
}

function readStatus(doc: DocumentResponse): string {
  if (doc.page_count != null) {
    return `Read, ${doc.page_count} ${doc.page_count === 1 ? "page" : "pages"}`;
  }
  if (doc.sheet_count != null) {
    return `Read, ${doc.sheet_count} ${doc.sheet_count === 1 ? "sheet" : "sheets"}`;
  }
  return "Read";
}

// The bid's files, one line each, a file that could not be read first.
// `reading`: a run is reading at least one of them for its requirements, and
// each line says what the run does with the file.
export function fileLines(docs: readonly DocumentResponse[], reading: boolean): FileLine[] {
  const lines = docs.map((doc): FileLine => {
    const line = (status: string, tone: FileLine["tone"] = "quiet") => ({
      id: doc.id,
      name: doc.filename,
      status,
      tone,
    });
    if (doc.parse_status === "failed") return line("Could not be read", "alarm");
    if (doc.parse_status !== "parsed") return line("Being read");
    if (!reading) return line(readStatus(doc));
    if (doc.being_read === true) return line("Being read now", "ink");
    if (doc.doc_type === "pricing_workbook") return line("For the pricing check");
    // A kind the requirements are never taken from has no state at all.
    if (doc.extraction_state == null) return line("Not read for requirements");
    return line("Not in this run");
  });
  return [
    ...lines.filter((one) => one.tone === "alarm"),
    ...lines.filter((one) => one.tone !== "alarm"),
  ];
}

// ------------------------------------------------------------ the start, held

// Why a run cannot start, from the bid's own document counts: the api refuses
// one while any file is unread or could not be read. It is said after a run
// only. Replacing or removing the file is then the documents page's, so neither
// is offered here.
function filesHold(bid: BidListItemResponse): string | null {
  const { total, parsed, failed } = bid.documents;
  if (total === 0)
    return "This bid has no documents. A run can start once they are added and read.";
  if (failed > 0) {
    const files = failed === 1 ? "One file" : `${Word(failed)} files`;
    return `${files} could not be read. A run can start once every file is read.`;
  }
  const unread = total - parsed;
  if (unread <= 0) return null;
  if (total === 1) return "The file is still being read. A run can start once it is read.";
  return unread === 1
    ? `One of ${word(total)} files is still being read. A run can start once it is read.`
    : `${Word(unread)} of ${word(total)} files are still being read. A run can start once they are read.`;
}

function notAddedWords(batch: Batch | null): string | null {
  if (batch === null) return null;
  const names = batch.files.filter((file) => file.at.step === "failed").map((file) => file.name);
  return names.length === 0 ? null : startWithout(names);
}

// ------------------------------------------------------------ the reviews

// "The requirements are waiting for a decision."
const REVIEW_IS: Readonly<Record<GateType, string>> = {
  requirement_review: "The requirements are",
  cost_budget: "The spend cap is",
  compliance_review: "Compliance is",
  resource_selection: "The team is",
  commercial_approval: "Pricing is",
  finding_resolution: "The final check is",
  final_readiness: "The sign-off is",
};

// After "can": "Vikram Menon can confirm it too."
const DECIDE_IT: Readonly<Record<GateType, string>> = {
  requirement_review: "confirm them",
  cost_budget: "decide it",
  compliance_review: "confirm it",
  resource_selection: "confirm it",
  commercial_approval: "approve it",
  finding_resolution: "decide it",
  final_readiness: "sign it off",
};

// After "It is theirs to".
const THEIRS_TO: Readonly<Record<GateType, string>> = {
  requirement_review: "confirm the requirements",
  cost_budget: "approve more spend, or to stop the bid",
  compliance_review: "confirm compliance",
  resource_selection: "confirm the team",
  commercial_approval: "approve pricing",
  finding_resolution: "decide the final check",
  final_readiness: "sign the bid off",
};

// At an open sign-off, when the last readiness report is about the bid as it
// was before a change: that, and whether a complete final check has seen the
// bid as it is now. "Complete": one can end without all of its checks, and does
// not count then.
export const signOffChanged = (checked: boolean) =>
  `The bid has changed since TenderOS last worked out what blocks the sign-off. ${
    checked
      ? "The final check has run on the bid as it is now. A new readiness report, on the sign-off page, says what blocks it."
      : "No complete final check has seen the bid as it is now, and that blocks the sign-off."
  }`;

const BLOCKERS_NOT_READ = "What blocks the sign-off now could not be read.";
const BLOCKERS_OLD =
  "This may be out of date. What blocks the sign-off could not be read again just now.";

function signOffUnread(signOff: SignOffNow | null): string | null {
  if (signOff?.kind === "current") return signOff.mayBeOld ? BLOCKERS_OLD : null;
  return signOff?.kind === "opened" && signOff.failed ? BLOCKERS_NOT_READ : null;
}

interface ReviewWords {
  line: LargeLine;
  sentence: string;
  tally: TallyPart[] | null;
  buttons: BidButton[];
}

// What the requirement review says of the ones to look at first. By the api's
// own count of them; a snapshot stored before that count existed has the
// failed checks only, a person's look at them not told apart.
function needsLookWords(now: RequirementReviewSummary): string {
  const look = now.needs_look_count ?? null;
  if (look !== null) {
    if (look === 0) return "";
    return look === 1 ? " One needs a look first." : ` ${Word(look)} need a look first.`;
  }
  const failed = now.mandatory_verification_failed_count ?? 0;
  if (failed === 0) return "";
  return failed === 1
    ? " One mandatory requirement did not pass its check against the page."
    : ` ${Word(failed)} mandatory ones did not pass its check against the page.`;
}

// A review this person can decide. Its counts are the live ones.
function myReview(gate: BidOpenGate, facts: WordFacts): ReviewWords {
  const { bid, name } = facts;
  const gates = facts.gates ?? [];
  const to = (step: StepKey) => page(bid, step);
  const proposal = link("Read the proposal", to("proposal"));

  switch (gate.gate_type) {
    case "requirement_review": {
      const now = liveSummary("requirement_review", gates, bid.open_gate) ?? gate.summary;
      const found = `TenderOS found ${countOf(now.requirement_count, "requirement", "requirements")} in the tender, ${word(now.mandatory_count)} of them mandatory. It carries on once they are confirmed.`;
      return {
        line: mine(name, "", "the requirements need you"),
        sentence: `${found}${needsLookWords(now)}`,
        tally: null,
        buttons: [link("Review the requirements", to("requirements"), true)],
      };
    }
    case "compliance_review": {
      const now = liveSummary("compliance_review", gates, bid.open_gate) ?? gate.summary;
      return complianceWords(now, whoseAnswers(gates, bid.open_gate)?.others ?? 0, facts);
    }
    case "resource_selection": {
      const now = liveSummary("resource_selection", gates, bid.open_gate) ?? gate.summary;
      const empty = now.unselected_role_count;
      const nobody =
        empty === null || empty === undefined
          ? ""
          : empty === 0
            ? " Every role has somebody selected."
            : empty === 1
              ? " One role has nobody selected yet."
              : ` ${Word(empty)} roles have nobody selected yet.`;
      return {
        line: mine(name, "", "the team needs you"),
        sentence: `TenderOS proposed people for ${countOf(now.role_count, "role", "roles")}.${nobody}`,
        tally: null,
        buttons: [link("Review the team", to("team"), true)],
      };
    }
    case "commercial_approval": {
      const now = liveSummary("commercial_approval", gates, bid.open_gate) ?? gate.summary;
      const all = now.finding_count;
      const sentence =
        all === 0
          ? "The pricing check has no findings."
          : `The pricing check has ${countOf(all, "finding", "findings")}, ${ofThem(now.critical_count)} critical.`;
      return {
        line: mine(name, "", "pricing needs you"),
        sentence,
        tally: null,
        buttons: [link("Review pricing", to("pricing"), true)],
      };
    }
    case "finding_resolution": {
      const now = liveSummary("finding_resolution", gates, bid.open_gate) ?? gate.summary;
      const all = now.open_finding_count;
      const sentence =
        all === 0
          ? "TenderOS checked its own draft and has no open findings."
          : `TenderOS checked its own draft and has ${countOf(all, "open finding", "open findings")}, ${ofThem(now.critical_count)} critical or major.`;
      return {
        line: mine(name, "", "the final check needs you"),
        sentence,
        tally: null,
        buttons: [link("Review the final check", to("final_check"), true), proposal],
      };
    }
    case "final_readiness": {
      const { signOff } = facts;
      const needsYou = mine(name, "", "the sign-off needs you");
      const openIt = link("Open the sign-off", to("sign_off"), true);
      if (signOff?.kind === "changed") {
        return {
          line: needsYou,
          sentence: signOffChanged(signOff.checked),
          tally: null,
          buttons: [openIt, link("See the final check", to("final_check"))],
        };
      }
      if (signOff?.kind === "current") {
        const blockers = signOff.blockers.length;
        return {
          line: blockers === 0 ? mine(name, "", "the bid is ready to sign off") : needsYou,
          sentence:
            blockers === 0
              ? "Nothing blocks the sign-off."
              : blockers === 1
                ? "One thing blocks the sign-off. The sign-off page says what."
                : `${Word(blockers)} things block the sign-off. The sign-off page lists each.`,
          tally: null,
          buttons: [openIt, proposal],
        };
      }
      const blocked = signOff?.kind === "opened" ? signOff.blocked : null;
      const what =
        blocked === null
          ? ""
          : blocked === 0
            ? "When it opened, nothing blocked the sign-off."
            : `When it opened, ${countOf(blocked, "thing", "things")} blocked the sign-off.`;
      return { line: needsYou, sentence: what, tally: null, buttons: [openIt, proposal] };
    }
    case "cost_budget":
      return {
        line: mine(name, "this run has ", "reached its spend cap"),
        sentence: "TenderOS paused before its next costly step. Everything found so far is saved.",
        tally: null,
        buttons: [
          act("Approve and carry on", "approve_spend", true),
          act("Stop the bid", "stop_bid"),
        ],
      };
  }
}

// "38 requirements", "nine roles", "one finding".
const countOf = (count: number, one: string, many: string) =>
  `${word(count)} ${count === 1 ? one : many}`;

// "one of them", "none of them", "both of them".
const ofThem = (count: number) => (count === 0 ? "none of them" : `${word(count)} of them`);

// Compliance, by three counts: J still need a person (the api's live count,
// which goes down as answers are approved), M are met and need nobody, and A,
// the rest, are approved though not met. The tally beside it counts every met
// answer, so when some of them are among the J the sentence says what is true
// of the others: that they need nothing from this person. `others` of the J are closed
// to this person and wait for a colleague: the review is still theirs to finish, and
// the line and the button count only what they can answer.
function complianceWords(
  now: ComplianceReviewSummary,
  others: number,
  facts: WordFacts,
): ReviewWords {
  const { bid, name } = facts;
  const all = now.compliance_entry_count;
  const counts = now.status_counts ?? null;
  const met = metForNobody(now);
  const someMetAreLeft = (now.met_needs_judgement_count ?? 0) > 0;
  const left = now.needs_judgement_count ?? null;
  const to = page(bid, "compliance");
  const answered = `TenderOS answered ${countOf(all, "requirement", "requirements")} from your library.`;
  const tally = counts === null ? null : tallyOf(counts);
  const areMet =
    met === null
      ? ""
      : met === 0
        ? " None are met"
        : met === 1
          ? ` One is met${someMetAreLeft ? " and needs nothing from you" : ""}`
          : ` ${Word(met)} are met${someMetAreLeft ? " and need nothing from you" : ""}`;

  // A snapshot with no live count: no number is claimed.
  if (left === null) {
    return {
      line: mine(name, "", "compliance needs you"),
      sentence: `${answered}${areMet}${areMet === "" ? "" : "."}`,
      tally,
      buttons: [link("Review compliance", to, true)],
    };
  }

  const approved = met === null ? 0 : Math.max(0, all - met - left);
  const more =
    approved === 0
      ? ""
      : `${someMetAreLeft ? "," : ""} and ${
          approved === 1 ? "one more is approved" : `${word(approved)} more are approved`
        }`;

  if (left === 0) {
    const sentence =
      met !== null && met === all && all > 0
        ? `${answered} ${all === 1 ? "It is met." : `All ${word(all)} are met.`}`
        : `${answered}${areMet}${areMet === "" ? "" : `${more}.`}`;
    // Nobody is needed, and the sign-off still stops: at an answer approved
    // though it is not met, at a met one whose proof has run out, or at a
    // mandatory requirement with no answer.
    const blocking = now.blocking_count ?? 0;
    const blocks =
      blocking === 0
        ? ""
        : ` ${Word(blocking)} ${blocking === 1 ? "requirement still blocks" : "requirements still block"} the sign-off.`;
    return {
      line: mine(name, "", "compliance is ready to confirm"),
      sentence: `${sentence}${blocks}`,
      tally,
      buttons: [link("Review compliance", to, true)],
    };
  }

  const before = `${answered}${areMet}${areMet === "" ? "" : `${more}.`}`;
  // The J are all that is left beside the met ones.
  const areTheRest = approved === 0 && met !== null;
  const own = left - others;
  if (own === 0) {
    const which = areTheRest
      ? `the other ${left === 1 ? "one" : word(left)}`
      : left === 1
        ? "the one that waits"
        : `the ${word(left)} that wait`;
    return {
      line: waitLine(name, left),
      sentence: `${before} Your role cannot open what TenderOS read for ${which}. You can still finish the review.`,
      tally,
      buttons: [link("Review compliance", to, true)],
    };
  }

  // "33 are met and need nothing from you. The other nine need your judgement."
  const needYours = `${own === 1 ? "needs" : "need"} your judgement`;
  const judgement =
    others > 0
      ? ` ${Word(own)} ${areTheRest ? `of the other ${word(left)}` : "still"} ${needYours}, and ${word(others)} ${waitOnOthers(others)}.`
      : areTheRest
        ? ` The other ${own === 1 ? "one" : word(own)} ${needYours}.`
        : ` ${Word(own)} still ${needYours}.`;
  return {
    line: mine(name, "", own === 1 ? "one answer needs you" : `${word(own)} answers need you`),
    sentence: `${before}${judgement}`,
    tally,
    buttons: [link(reviewThe(own), to, true)],
  };
}

// Under a review that is mine: who else can decide, and since when.
function alsoCan(gate: BidOpenGate, facts: WordFacts): string {
  const others = gate.deciders.filter((one) => one.user_id !== facts.myId);
  const waiting = `Waiting since ${since(gate.requested_at, facts)}.`;
  if (others.length === 0) return waiting;
  return `${nameDeciders(others, null)} can ${DECIDE_IT[gate.gate_type]} too. ${waiting}`;
}

// The pages a person who cannot decide may still open.
function seeButtons(gate: BidOpenGate, facts: WordFacts): BidButton[] {
  const { bid, actions } = facts;
  const to = (step: StepKey) => page(bid, step);
  switch (gate.gate_type) {
    case "requirement_review":
      return [link("See the requirements", to("requirements"))];
    case "compliance_review":
      return [link("See the answers", to("compliance"))];
    case "resource_selection":
      return [link("See the team", to("team"))];
    case "commercial_approval":
      return actions.has("view_pricing")
        ? [link("See pricing", to("pricing"))]
        : [link("See the answers", to("compliance")), link("See the team", to("team"))];
    case "finding_resolution":
    case "final_readiness":
      return [
        link("Read the proposal", to("proposal")),
        link("See the final check", to("final_check")),
      ];
    case "cost_budget":
      return [];
  }
}

// A review that is someone else's. One or two people who can decide are in
// the line by name; with more, or none, the line is about the review.
function theirReview(
  gate: BidOpenGate,
  facts: WordFacts,
): { line: LargeLine; sentence: string; panel: Panel } {
  const { name, myId } = facts;
  const deciders = gate.deciders;
  const waiting = `Waiting since ${since(gate.requested_at, facts)}.`;
  if (deciders.length === 1 || deciders.length === 2) {
    const full = latest(facts.gates ?? [], gate.gate_type);
    // The spend cap is approved or stopped, never sent back; a review at its
    // send-back limit cannot be sent back again.
    const canSendBack =
      gate.gate_type !== "cost_budget" &&
      (full === null || full.allowed_decisions.includes("request_changes"));
    const back = canSendBack ? ", or to send it back with a note" : "";
    return {
      line: theirs(`${nameDeciders(deciders, myId)} has the next move.`),
      sentence: `${nothing(name)} It is theirs to ${THEIRS_TO[gate.gate_type]}${back}. ${waiting}`,
      panel: { kind: "standing", title: "What they are deciding on" },
    };
  }
  const line = theirs(`${REVIEW_IS[gate.gate_type]} waiting for a decision.`);
  const panel: Panel = { kind: "standing", title: "Where the bid stands" };
  if (deciders.length === 0) {
    return { line, sentence: `Nobody here can ${REVIEW_ACT[gate.gate_type]} yet.`, panel };
  }
  return {
    line,
    sentence: `${nameDeciders(deciders, myId)} can ${DECIDE_IT[gate.gate_type]}. ${nothing(name)} Home will say when there is.`,
    panel,
  };
}

// ------------------------------------------------------------ a run that ended

// What stopped a failed run, with the time where the api's code is about a
// moment. An unknown code has the api's own message.
function failedBecause(reason: RunFailureReason | null, when: string | null): string {
  const then = when === null ? "" : ` ${when}`;
  switch (reason?.code) {
    case "TIMED_OUT":
      return `${RUN_ENDING.timed_out}${then}.`;
    case "WORKER_LOST":
      return `${RUN_ENDING.worker_lost}${then}.`;
    case "NEXT_STEP_NOT_STARTED":
      return "Its next step did not start.";
    case "AI_PROVIDER_FAILED":
      return "The AI provider did not answer.";
    case "AI_ANSWER_UNREADABLE":
      return "The AI provider's answer could not be read.";
    case "UNEXPECTED_ERROR":
      return "It met an unexpected error.";
    default: {
      const message = reason?.message?.trim() ?? "";
      if (message === "") return "";
      return /[.!?]$/.test(message) ? message : `${message}.`;
    }
  }
}

const FRESH = "A new run starts from the beginning.";

const isGateType = (value: string | null | undefined): value is GateType =>
  value != null && value in REVIEW_PLACE;

// ------------------------------------------------------------ the whole of it

export function nowWords(facts: WordFacts): NowWords {
  const { bid, moment, holder, actions, name, docs, batch, roles } = facts;
  const total = bid.documents.total;
  const mayAdd = actions.has("upload_client_docs");
  const mayStart = actions.has("create_bid");
  const starters = whoMay(roles, "create_bid");
  const documents = page(bid, "documents");
  const proposal = link("Read the proposal", page(bid, "proposal"));
  const onBid: Panel = { kind: "files", title: "What is on the bid", reading: false };
  const add = act("Add another document", "add");

  const base: NowWords = {
    waiting: false,
    line: theirs(""),
    pill: null,
    progress: null,
    sentence: [],
    tally: null,
    buttons: [],
    held: null,
    notAdded: null,
    under: null,
    unread: null,
    still: null,
    cancel: null,
    panel: { kind: "none" },
  };

  switch (moment.kind) {
    case "empty":
      if (moment.mine) {
        return {
          ...base,
          line: mine(name, "this bid ", "needs its documents"),
          sentence: [
            "Add the tender and everything that came with it: annexures, corrigenda, the pricing workbook. TenderOS reads each file as it arrives.",
          ],
          buttons: [act("Choose the documents", "choose", true)],
          panel: { kind: "drop" },
        };
      }
      return {
        ...base,
        line: theirs("This bid is waiting for its documents."),
        sentence: [`${nothing(name)} Home will say when there is.`],
        panel: onBid,
      };

    case "sending": {
      const going = batch === null ? 0 : thisRun(batch).length;
      const until =
        going === 0 ? "they are in" : `${allThem(going)} ${going === 1 ? "is" : "are"} in`;
      const read =
        going === 0
          ? "they have been read"
          : `${allThem(going)} ${going === 1 ? "has" : "have"} been read`;
      // A replacement alone: one file, and the bid was not just opened.
      if (batch !== null && allReplacements(batch)) {
        return {
          ...base,
          line: theirs("The replacement is going in."),
          sentence: [
            "You can move around TenderOS while it goes. Just keep this tab open until it is in.",
          ],
          panel: { kind: "uploads" },
        };
      }
      return {
        ...base,
        line: theirs(
          name === null
            ? "Your bid is open. Its documents are going in."
            : `Your bid is open, ${name}. Its documents are going in.`,
        ),
        sentence: [
          `You can move around TenderOS while ${going === 1 ? "it goes" : "they go"}. Just keep this tab open until ${until}.`,
        ],
        buttons: mayStart ? [act("Start the run", "start", true)] : [],
        held: mayStart ? { words: `You can start once ${read}.`, to: null } : null,
        panel: { kind: "uploads" },
      };
    }

    case "reading": {
      const { parsed } = bid.documents;
      const soFar =
        total === 1
          ? "The document is still being read."
          : parsed === 0
            ? total === 2
              ? "Neither of the two read so far."
              : `None of the ${word(total)} read so far.`
            : `${Word(parsed)} of ${word(total)} read so far.`;
      const who = mayStart || starters === null ? "" : ` ${starters} starts the run.`;
      return {
        ...base,
        line: theirs("TenderOS is reading the documents. Nothing for you to do now."),
        sentence: [`${soFar}${who}`],
        buttons: [
          ...(mayStart ? [act("Start the run", "start", true)] : []),
          ...(mayAdd ? [add] : []),
        ],
        held: mayStart
          ? {
              words: `You can start the run once ${allThem(total)} ${total === 1 ? "is" : "are"} read.`,
              to: null,
            }
          : null,
        notAdded: mayStart ? notAddedWords(batch) : null,
        panel: onBid,
      };
    }

    case "file_failed":
      return { ...base, ...fileFailedWords(facts, moment.mine), panel: onBid };

    case "ready":
      if (moment.mine) {
        const next = actions.has("review_requirements")
          ? "Then it stops and waits for you to confirm them."
          : "Then it stops for the requirements to be confirmed.";
        return {
          ...base,
          line: {
            before: "",
            marked: "Ready when you are",
            after: name === null ? "." : `, ${name}.`,
          },
          sentence: [
            `TenderOS has read ${allOf(total, "document", "documents")}. Start, and it takes out every requirement with the page it came from. ${next}`,
          ],
          buttons: [act("Start the run", "start", true), ...(mayAdd ? [add] : [])],
          notAdded: notAddedWords(batch),
          under: mayAdd ? "Missing an annexure? Add it before you start." : null,
          panel: onBid,
        };
      }
      return {
        ...base,
        line: theirs("This bid is ready to start."),
        sentence: [`${nothing(name)}${starters === null ? "" : ` ${starters} starts the run.`}`],
        buttons: mayAdd ? [add] : [],
        panel: onBid,
      };

    case "working":
      return { ...base, ...workingWords(facts, moment) };

    case "review": {
      const gate = moment.gate;
      const signOff = gate.gate_type === "final_readiness" ? facts.signOff : null;
      if (signOff?.kind === "reading") return { ...base, waiting: true };
      const unread = signOffUnread(signOff);
      const redo = redoSentence(bid, holder, facts.gates, facts.view);
      const first = redo === null ? "" : `${redo} `;
      if (moment.mine) {
        const review = myReview(gate, facts);
        return {
          ...base,
          line: review.line,
          sentence: [`${first}${review.sentence}`],
          tally: review.tally,
          buttons: review.buttons,
          under: alsoCan(gate, facts),
          unread,
          panel:
            gate.gate_type === "cost_budget"
              ? { kind: "spend" }
              : // What blocks the sign-off is not known: there is nothing to
                // start with, and the rows say so.
                gate.gate_type === "final_readiness" && signOff?.kind !== "current"
                ? { kind: "standing", title: "Where the bid stands" }
                : { kind: "start_with", gateType: gate.gate_type },
        };
      }
      const review = theirReview(gate, facts);
      const changed = signOff?.kind === "changed" ? ` ${signOffChanged(signOff.checked)}` : "";
      return {
        ...base,
        line: review.line,
        sentence: [`${first}${review.sentence}${changed}`],
        buttons: seeButtons(gate, facts),
        unread,
        panel: review.panel,
      };
    }

    case "ended":
      return { ...base, ...endedWords(facts, moment.how) };

    case "signed": {
      const record: Panel = { kind: "record" };
      if (!moment.mine) {
        const packers = whoMay(roles, "build_submission_pack");
        const who = packers === null ? "" : ` ${packers} makes the pack and sends it in.`;
        return {
          ...base,
          line: theirs("This bid is signed off."),
          sentence: [`${nothing(name)}${who}`],
          buttons: [proposal],
          panel: record,
        };
      }
      const { against, ...pack } = packWords(facts);
      return { ...base, ...pack, panel: against ? { kind: "against" } : record };
    }

    case "closed": {
      // A closed bid's status is never "created" (bidState.ts); this is for
      // the types.
      if (bid.status === "created") return base;
      return {
        ...base,
        ...closedWords(bid.status, facts),
        panel:
          bid.outcome?.kind === "signed_off"
            ? { kind: "record" }
            : bid.run === null
              ? onBid
              : { kind: "standing", title: "Where the bid stood" },
      };
    }
  }

  // ---------------------------------------------------------- helpers in reach of `base`

  function fileFailedWords(
    f: WordFacts,
    isMine: boolean,
  ): Pick<NowWords, "line" | "sentence" | "buttons"> {
    const count = Math.max(1, bid.documents.failed);
    const what =
      count === 1 ? "one file could not be read" : `${word(count)} files could not be read`;
    const doc = firstFailed(docs);
    const see = link(isMine ? "Check the documents" : "See the documents", documents);

    // The documents are not read: the line stands, and the sentence names nothing.
    if (doc === null) {
      return {
        line: isMine ? mine(name, "", what) : theirs(`${capital(what)}.`),
        sentence: [isMine ? "The documents page says which, and why." : nothing(name)],
        buttons: [see],
      };
    }

    const others = (docs ?? []).filter((one) => one.id !== doc.id);
    const othersReady =
      others.length > 0 && others.every((one) => one.parse_status === "parsed")
        ? others.length === 1
          ? " The other one is ready."
          : ` The other ${word(others.length)} are ready.`
        : "";
    // What went wrong, then what to do about it. Only a person who can do it
    // is told what to do: the api's message is the reason first, and its
    // advice after it (ingestion_failures.py).
    const [cause, advice] = reasonAndAdvice(doc.failure_message);
    const isProtected = doc.failure_code === "FILE_PROTECTED";
    const reason: Rich = isProtected
      ? [{ b: doc.filename }, " is protected with a password."]
      : [{ b: doc.filename }, ` could not be read.${cause}`];
    const why: Rich = [
      ...reason,
      isProtected ? " Replace it with a copy that opens without one, or remove it." : advice,
    ];

    if (!isMine) {
      return {
        line: theirs(`${capital(what)}.`),
        sentence: [...reason, ` ${nothing(name)}`],
        buttons: [see],
      };
    }

    // A kind this role is refused: no Replace, no Remove, and the move is not
    // theirs. The sentence says whose it is.
    const lacks = restrictedBy(doc, f.actions);
    if (lacks !== null) {
      const who = whoMay(roles, "upload_client_docs", lacks);
      const can =
        who === null
          ? " Your role cannot replace or remove this kind of file."
          : ` ${who} can replace or remove it.`;
      return {
        line: theirs(`${capital(what)}.`),
        sentence: [...reason, can],
        buttons: [link("See the documents", documents)],
      };
    }

    const code = doc.failure_code ?? "";
    if (OWN_FAILURES.has(code)) {
      return {
        line: mine(name, "", what),
        sentence: [...why, othersReady],
        buttons: [link("Check the documents", documents, true)],
      };
    }
    return {
      line: mine(name, "", what),
      sentence: [...why, othersReady],
      buttons: [
        act("Replace the file", "replace", true),
        act("Remove it", "remove"),
        // Scanned pages may read on a second try, which is on the documents page.
        ...(code === "TEXT_RECOGNITION_FAILED" ? [see] : []),
      ],
    };
  }

  function workingWords(
    f: WordFacts,
    working: Extract<Moment, { kind: "working" }>,
  ): Partial<NowWords> {
    const run = bid.run;
    const step = run?.step ?? null;
    const idle = "Nothing for you to do now.";
    const mayConfirm = actions.has("review_requirements");
    const redo = redoSentence(bid, holder, f.gates, f.view);
    const first = redo === null ? "" : `${redo} `;
    const closing = "It stops when the next review is ready. You can close this page.";
    const cancel = actions.has("cancel_workflow_run")
      ? { started: run?.started_at ? `Started ${at(run.started_at, f)}.` : null }
      : null;
    const extracting = step === "extracting_requirements" && working.how === "step";
    // The api marks a file as being read while the run's task works on it: no
    // file is before the run has its list, or while it waits to try again.
    // The title and each file's own words both follow this one answer.
    const reading = extracting && (f.docs ?? []).some((doc) => doc.being_read === true);
    // Before any review exists there is nothing to stand on but the files.
    // Reviews that are not read are not "no reviews": the standing panel
    // waits for them, and says so if they cannot be read.
    const panel: Panel =
      extracting || (f.gates !== null && f.gates.length === 0)
        ? reading
          ? { kind: "files", title: "What it is reading", reading }
          : onBid
        : { kind: "standing", title: "Where the bid stands" };

    if (working.slow !== null) {
      const due =
        working.slow.dueAt === null ? null : formatClock(working.slow.dueAt, f.view ?? {});
      const provider = working.slow.why === "provider";
      const start = provider
        ? "The provider did not answer. TenderOS tries again by itself"
        : "A step did not finish. TenderOS tries it again by itself";
      const end = ", and carries on from where it was.";
      return {
        line: theirs(
          provider
            ? "TenderOS is waiting on the AI provider. Nothing for you to do."
            : "TenderOS is trying a step again. Nothing for you to do.",
        ),
        sentence: due === null ? [`${start}${end}`] : [`${start} at about `, { b: due }, end],
        cancel,
        panel,
      };
    }
    if (working.how === "revising") {
      return {
        line: theirs(`TenderOS is working on what its final check found. ${idle}`),
        sentence: [`It is revising the proposal, then checks it again. ${closing}`],
        cancel,
        panel,
      };
    }
    if (working.how === "moving_on") {
      return {
        line: theirs(`TenderOS is moving on to the next step. ${idle}`),
        sentence: [`${first}${closing}`],
        cancel,
        panel,
      };
    }
    if (extracting) {
      const parts = run?.extraction ?? null;
      const counted = parts !== null && parts.total > 0;
      const allRead = counted && parts.done >= parts.total;
      const stops = mayConfirm
        ? "it stops for you to confirm the requirements. You can close this page. Home will say when it is your move."
        : "it stops for the requirements to be confirmed. You can close this page.";
      return {
        line: theirs(`TenderOS is reading the tender. ${idle}`),
        progress: !counted
          ? null
          : {
              done: Math.min(parts.done, parts.total),
              total: parts.total,
              words: allRead
                ? [
                    { b: `All ${parts.total} parts` },
                    " read. TenderOS is checking the mandatory requirements.",
                  ]
                : [{ b: `${parts.done} of ${parts.total} parts` }, " read for requirements"],
            },
        sentence: [`${first}${allRead ? "Then " : "When it has them all, "}${stops}`],
        cancel,
        panel,
      };
    }
    const doing = step === null ? "starting the run" : (STEP_DOING[step] ?? "working on this bid");
    return {
      line: theirs(`TenderOS is ${doing}. ${idle}`),
      sentence: [`${first}${closing}`],
      cancel,
      panel,
    };
  }

  function endedWords(
    f: WordFacts,
    how: Extract<Moment, { kind: "ended" }>["how"],
  ): Partial<NowWords> {
    const run = bid.run;
    const outcome = bid.outcome;
    const ended = run?.completed_at ?? outcome?.decided_at ?? null;
    const hold = filesHold(bid);
    const held = mayStart && hold !== null ? { words: hold, to: documents } : null;
    const start = (primary: boolean) =>
      mayStart ? [act("Start a new run", "start", primary)] : [];
    const check = link("Check the documents", documents);
    const others =
      starters === null
        ? null
        : mayStart
          ? `${starters} can start it.`
          : `${starters} can start a new run.`;
    const place = isGateType(outcome?.gate_type) ? REVIEW_PLACE[outcome.gate_type] : null;
    const by = outcome?.decided_by_name ?? null;
    const standing: Panel =
      f.gates !== null && f.gates.length === 0
        ? onBid
        : { kind: "standing", title: "Where the bid stands" };

    switch (how) {
      case "failed": {
        const step = run?.step ?? null;
        const doing = step === null ? null : (STEP_DOING[step] ?? null);
        const line =
          step === null
            ? "The run stopped before it began."
            : doing === null
              ? "The run stopped."
              : `The run stopped while ${doing}.`;
        const because = failedBecause(
          outcome?.reason ?? null,
          ended === null ? null : at(ended, f),
        );
        const { parsed } = bid.documents;
        const safe =
          total > 0 && parsed === total
            ? ` ${capital(allOf(total, "document", "documents"))} ${total === 1 ? "is" : "are"} safe, so there is nothing to upload again.`
            : "";
        const mineToo = mayStart ? "" : ` ${nothing(name)}`;
        return {
          line: theirs(line),
          pill: { tone: "alarm", words: "Run failed" },
          sentence: [`${because}${safe} ${FRESH}${mineToo}`.trim()],
          buttons: [...start(true), check],
          held,
          under: others,
          panel: onBid,
        };
      }
      case "cancelled":
        return {
          line: theirs("This run was cancelled."),
          sentence: [
            `${ended === null ? "" : `It was cancelled ${at(ended, f)}. `}Work already done is kept. ${FRESH}`,
          ],
          buttons: [...start(true), check],
          held,
          under: others,
          panel: standing,
        };
      case "stopped": {
        const where = place === null ? "" : ` at ${place}`;
        const when = outcome?.decided_at ?? ended;
        return {
          line: theirs(
            by === null ? `This bid was stopped${where}.` : `${by} stopped this bid${where}.`,
          ),
          sentence: [`${when === null ? "" : `It was stopped ${at(when, f)}. `}${FRESH}`],
          // Secondary: a person chose to stop it.
          buttons: start(false),
          held,
          under: others,
          panel: { kind: "record" },
        };
      }
      case "sent_back": {
        const where = place === null ? "" : ` at ${place}`;
        const when = outcome?.decided_at ?? ended;
        return {
          line: theirs(
            by === null ? `Changes were asked for${where}.` : `${by} asked for changes${where}.`,
          ),
          sentence: [`${when === null ? "" : `That run ended there ${at(when, f)}. `}${FRESH}`],
          buttons: start(true),
          held,
          under: others,
          panel: { kind: "record" },
        };
      }
      case "other":
        return {
          line: theirs("This bid has no run going."),
          sentence: ["Its last run has ended."],
          buttons: start(true),
          held,
          under: others,
          panel: onBid,
        };
    }
  }
}

// ------------------------------------------------------------ the panels' rows

export interface Row {
  label: string;
  value: string;
}

export const SPEND_TITLE = "What it has spent";

// The spend cap's panel: three amounts, then what approving does.
export function spendRows(facts: WordFacts): { rows: Row[]; note: string } | null {
  const gate = facts.bid.open_gate;
  if (gate === null || gate.gate_type !== "cost_budget") return null;
  const now = liveSummary("cost_budget", facts.gates ?? [], gate) ?? gate.summary;
  return {
    rows: [
      { label: "This run, so far", value: formatUsd(now.accumulated_cost_usd) },
      { label: "The cap for one run", value: formatUsd(now.budget_usd) },
      { label: "Over by", value: formatUsd(now.overage_usd) },
    ],
    note: `Approving lets this run carry on. The cap stays at ${formatUsd(now.budget_usd)}, so TenderOS asks again before more work: a revision of the proposal, or a review sent back. A new run starts from zero.`,
  };
}

const STANDING: readonly {
  type: Exclude<GateType, "cost_budget" | "final_readiness">;
  label: string;
  did: string;
}[] = [
  { type: "requirement_review", label: "Requirements", did: "Confirmed" },
  { type: "compliance_review", label: "Compliance", did: "Confirmed" },
  { type: "resource_selection", label: "Team", did: "Confirmed" },
  { type: "commercial_approval", label: "Pricing", did: "Approved" },
  { type: "finding_resolution", label: "Final check", did: "Reviewed" },
];

export const PRIVATE_PRICING = "Private to the people who decide it";

// One row for each review the run has reached, from the reviews read: who
// decided a decided one, the open one's counts as they are now. A review the
// sign-off has opened again is not decided any more, whatever its last answer
// was: trail.ts says which those are, so this panel and the start-to-finish
// line cannot disagree. At an open sign-off, the page's one answer about it
// (signOffNow.ts).
export function standingRows(facts: WordFacts): Row[] {
  const { bid, actions } = facts;
  const gates = facts.gates ?? [];
  const openAgain = openAgainIn(facts);
  const rows: Row[] = [];
  for (const { type, label, did } of STANDING) {
    const gate = latest(gates, type);
    if (gate === null) continue;
    const again = openAgain.get(type);
    if (again !== undefined) {
      rows.push({ label, value: again === "now" ? "Being done again" : "Open again" });
    } else if (gate.status === "approved") {
      rows.push({ label, value: gate.decided_by_name ? `${did} by ${gate.decided_by_name}` : did });
    } else if (gate.status === "pending") {
      rows.push({ label, value: openCounts(type, facts) });
    } else if (gate.decision_payload?.closed_by === "run_cancelled") {
      // Cancelling a run closes its open review, stored as rejected although
      // nobody decided it (db/repositories/gates.py).
      rows.push({ label, value: "Never decided" });
    } else {
      rows.push({ label, value: gate.status === "rejected" ? "Stopped here" : "Sent back" });
    }
  }
  const { signOff } = facts;
  if (signOff?.kind === "changed") {
    rows.push({ label: "Blocking the sign-off", value: "Not known since the bid changed" });
  } else if (signOff?.kind === "current" || signOff?.kind === "opened") {
    const now = signOff.kind === "current";
    const pending = latest(gates, "final_readiness");
    const counts = now
      ? signOff.counts
      : pending?.status === "pending"
        ? (pending.summary.counts ?? null)
        : null;
    const then = now ? "" : " when it opened";
    if (counts !== null) {
      const all = counts.requirements_total;
      const answered = counts.requirements_completed;
      if (all !== undefined && answered !== undefined) {
        // Not "Requirements": that is the confirmed review's row, above, and
        // a label is said once in a panel.
        rows.push({
          label: "Answers",
          value: `${all} ${all === 1 ? "requirement" : "requirements"}, ${answered} answered${then}`,
        });
      }
      const gaps = counts.resource_gaps;
      if (gaps !== undefined) {
        rows.push({
          label: "Roles with nobody",
          value: `${gaps === 0 ? "None" : gaps}${then}`,
        });
      }
    }
    const blockers = now ? signOff.blockers.length : signOff.blocked;
    const what = blockers === 0 ? "Nothing" : blockers === 1 ? "1 thing" : `${blockers} things`;
    rows.push({ label: "Blocking the sign-off", value: `${what}${then}` });
  }
  return rows;

  function openCounts(type: (typeof STANDING)[number]["type"], f: WordFacts): string {
    switch (type) {
      case "requirement_review": {
        const now = liveSummary(type, gates, bid.open_gate);
        return now === null
          ? "Waiting to be confirmed"
          : `${now.requirement_count} found, ${now.mandatory_count} mandatory`;
      }
      case "compliance_review": {
        const now = liveSummary(type, gates, bid.open_gate);
        if (now === null) return "Waiting to be confirmed";
        const met = metForNobody(now);
        const left = now.needs_judgement_count;
        if (met === null) return `${now.compliance_entry_count} answered`;
        return left === null || left === undefined ? `${met} met` : `${met} met, ${left} to judge`;
      }
      case "resource_selection": {
        const now = liveSummary(type, gates, bid.open_gate);
        if (now === null) return "Waiting to be confirmed";
        const roles = `${now.role_count} ${now.role_count === 1 ? "role" : "roles"}`;
        const empty = now.unselected_role_count;
        return empty === null || empty === undefined ? roles : `${roles}, ${empty} with nobody`;
      }
      case "commercial_approval": {
        // No count for a role that may not see pricing.
        if (!actions.has("view_pricing")) return PRIVATE_PRICING;
        const now = liveSummary(type, gates, f.bid.open_gate);
        if (now === null) return "Waiting for a decision";
        const all = now.finding_count;
        return all === 0
          ? "No findings"
          : `${all} ${all === 1 ? "finding" : "findings"}, ${now.critical_count} critical`;
      }
      case "finding_resolution": {
        const now = liveSummary(type, gates, bid.open_gate);
        if (now === null) return "Waiting for a decision";
        const all = now.open_finding_count;
        return all === 0 ? "No open findings" : `${all} open ${all === 1 ? "finding" : "findings"}`;
      }
    }
  }
}

export interface RecordWords {
  title: string;
  // The reviewer's own note, without quotation marks; null when none was left.
  quote: string | null;
  // Said in place of a note this person may not read. Not a quotation.
  withheld: string | null;
  name: string | null;
  // "Approver · 5 Jan 2027, 16:20 IST"
  by: string | null;
  // "When it opened, two things blocked it."
  more: string | null;
}

function byLine(role: string | null | undefined, when: string | null | undefined): string | null {
  const parts = [role ? roleWords(role) : null, recordTime(when)].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

const noteOf = (gate: GateResponse | null): string | null => {
  const notes = gate?.decision_payload?.notes;
  return typeof notes === "string" && notes.trim() !== "" ? notes.trim() : null;
};

// The sign-off's record, for a bid signed off; or the note of the reviewer
// who stopped the bid or sent it back, for a run that ended there. From the
// reviews read; when they are not to hand, from the bid's own outcome, which
// has the name and the time and no note.
export function recordWords(facts: WordFacts): RecordWords | null {
  const { bid } = facts;
  const outcome = bid.outcome;
  if (outcome === null || outcome === undefined) return null;
  const gates = facts.gates ?? [];

  if (outcome.kind === "signed_off") {
    const gate = latest(gates, "final_readiness");
    const approved = gate !== null && gate.status === "approved" ? gate : null;
    const blocked = approved?.summary.blockers.length ?? 0;
    return {
      title: "Approved for submission",
      quote: noteOf(approved),
      withheld: privateNote(approved),
      name: approved?.decided_by_name ?? outcome.decided_by_name ?? null,
      by: byLine(approved?.decided_by_role, approved?.decided_at ?? outcome.decided_at),
      more:
        blocked === 0
          ? null
          : blocked === 1
            ? "When it opened, one thing blocked it."
            : `When it opened, ${word(blocked)} things blocked it.`,
    };
  }

  if (outcome.kind !== "stopped" && outcome.kind !== "changes_requested") return null;
  const type = isGateType(outcome.gate_type) ? outcome.gate_type : null;
  const wanted = outcome.kind === "stopped" ? "rejected" : "changes_requested";
  const found = type === null ? null : latest(gates, type);
  const gate = found !== null && found.status === wanted ? found : null;
  const place = type === null ? null : REVIEW_PLACE[type];
  const title =
    outcome.kind === "stopped"
      ? place === null
        ? "Stopped by a reviewer"
        : `Stopped at ${place}`
      : place === null
        ? "Changes asked for"
        : `Changes asked for at ${place}`;
  return {
    title,
    quote: noteOf(gate),
    withheld: privateNote(gate),
    name: gate?.decided_by_name ?? outcome.decided_by_name ?? null,
    by: byLine(gate?.decided_by_role, gate?.decided_at ?? outcome.decided_at),
    more: null,
  };
}

// ------------------------------------------------------------ the page's own lines

export const TRAIL_TITLE = "The bid, start to finish";

export const LOADING_FAILED = {
  title: "This bid could not be opened",
  words: "TenderOS could not be reached just now.",
};

export const NOT_HERE = {
  title: "This bid is not here",
  words: "It may have been removed, or it belongs to an organisation you are not in.",
  link: "See your bids",
};

export const STALE = "This page may be out of date. TenderOS could not be reached just now.";
export const PART_FAILED = "This could not be read just now.";
export const REVIEWS_FAILED = "The reviews could not be read just now.";
export const POLL_STOPPED = "TenderOS has stopped checking this page by itself.";
export const CHECK_AGAIN = "Check again";

// A background check after a change to the bid's knowledge.
export const CHECK_RUNNING =
  "TenderOS is working out what a change to this bid's knowledge means for its answers.";
export const CHECK_FAILED =
  "A change to this bid's knowledge was not applied. It blocks the sign-off.";

export const KNOWLEDGE_LINK = {
  words: "Knowledge for this bid",
  more: "Your whole library. Leave out anything this bid should not use.",
};

// The map fills in once compliance is checked.
export const linksUp = (complianceChecked: boolean) => ({
  words: "How it links up",
  more: complianceChecked
    ? "Each answer, its proof and the page it rests on, as a map."
    : "A map of each answer and its proof. It fills in once compliance is checked.",
});

// The uploads panel's title while this tab's files go.
export function uploadsTitle(batch: Batch): string {
  if (!allReplacements(batch)) return cardTitle(batch);
  return batch.files.every(isFinished) ? "The replacement" : "Replacing a document";
}

// "Remove it" asks first.
export const removeQuestion = (filename: string) => ({
  question: `Remove ${filename}?`,
  consequence: "It leaves this bid. You can add it again later.",
  confirm: "Remove the file",
  busy: "Removing",
  keep: "Keep it",
});

// Why the api refused to remove a file, by its code and then its status.
export function notRemovedFor(status: number | null, code: string | null): string {
  switch (code) {
    case "DOCUMENT_RESTRICTED":
      return "Your role cannot remove this file.";
    case "DOCUMENT_IN_USE":
      return "Part of the bid rests on this file, so it cannot be removed. Replace it instead.";
    case "DOCUMENT_SUPERSEDED":
    case "DOCUMENT_DUPLICATE":
      return "This file has changed since the page read it. The page shows it as it is now.";
    case "DOCUMENT_BEING_READ":
      return "TenderOS is reading this file for requirements. It can be removed once that ends.";
    case "PRICING_CHECK_RUNNING":
      return "TenderOS is checking the pricing. The workbook can be removed once that ends.";
    case "SUBMISSION_PACK_BUILDING":
      return "TenderOS is making the submission pack. The file can be removed once that ends.";
  }
  if (status === null) return "TenderOS could not be reached, so the file was not removed.";
  if (status === 403) return "Your role cannot remove this file.";
  if (status === 404) return "This file is no longer on the bid.";
  return `TenderOS could not remove the file (${status}).`;
}

// "Stop the bid" asks first: it ends the run.
export const STOP_QUESTION = {
  question: "Stop this bid?",
  consequence:
    "The run ends here and cannot be carried on. Everything found so far is kept, and a new run starts from the beginning.",
  confirm: "Stop the bid",
  busy: "Stopping",
  keep: "Keep it open",
};

// "Cancel this run" asks first.
export const CANCEL_QUESTION = {
  question: "Cancel this run?",
  consequence:
    "Work already done is kept. A cancelled run cannot be carried on: a new run starts from the beginning.",
  confirm: "Cancel the run",
  busy: "Cancelling",
  keep: "Keep it running",
};

export const cancelRefused = (status: number | null) =>
  status === 403
    ? "Your role cannot cancel runs."
    : "TenderOS could not cancel the run just now. Try again.";

// What the start says when the api refuses it.
export const START_NEEDS_FILES = "Every document has to be read before the run can start.";
export const START_BID_CLOSED = "This bid is closed, so a run cannot start.";
export const START_FAILED = "TenderOS could not start the run just now. Try again.";
export const START_NOT_ALLOWED = "Your role cannot start a run.";

// The top right of the page. `tone`: how the first line is set.
export interface HeadWords {
  days: string | null;
  tone: "figure" | "alarm" | "passed" | "none";
  due: string | null;
}

const STATUS_WORD: Readonly<Record<Exclude<TenderStatus, "created">, string>> = {
  submitted: "Submitted",
  won: "Won",
  lost: "Lost",
  withdrawn: "Withdrawn",
};

// How long is left, and the due date in full. A due time always ends in
// "IST" here. "Deadline passed" is the bid's own top line on this page, so it
// is in ink; it is never in alarm and never "overdue".
export function headWords(bid: BidListItemResponse, holder: Holder, now = new Date()): HeadWords {
  const due = bid.submission_due_at ?? null;
  const full = due === null ? null : formatDueInFull(due, bid.due_time_set);
  if (holder === "closed") {
    const how = bid.status === "created" ? "Closed" : STATUS_WORD[bid.status];
    // A bid sent in early is still due: only a deadline that has passed "was".
    const passed = formatDaysLeft(due, bid.due_time_set, now) === "deadline passed";
    return {
      days: how,
      tone: "figure",
      due: full === null ? null : `${passed ? "Was due" : "Due"} ${full}`,
    };
  }
  if (due === null || full === null) return { days: "No deadline set", tone: "none", due: null };
  const left = formatDaysLeft(due, bid.due_time_set, now);
  if (left === null || left === "deadline passed") {
    return { days: "Deadline passed", tone: "passed", due: `Was due ${full}` };
  }
  const days = left === "due today" ? "Due today" : `${left} left`;
  // Near: the same IST days as Home's rows. Never on a signed-off bid.
  const count = daysLeft(due, now);
  const near = holder !== "signed_off" && count !== null && count >= 0 && count <= NEAR_DAYS;
  return { days, tone: near ? "alarm" : "figure", due: `Due ${full}` };
}

// Whether any file of this tab's is still on its way to the bid.
export const stillSending = (batch: Batch | null) =>
  batch !== null && !batch.files.every(isFinished);
