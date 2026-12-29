import type {
  BidListItemResponse,
  DocumentResponse,
  GateResponse,
  RequirementResponse,
  RolePermissionsResponse,
  TenderStatus,
} from "../api/client";
import { whoMay } from "../bid/bidWords";
import { STEP_PATH, redoSentence } from "../bid/trail";
import { mine, theirs } from "../bid/wordParts";
import type { LargeLine, Rich } from "../bid/wordParts";
import { runIsGoing } from "../documents/page/titleWords";
import { formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { outcomeWords } from "../gates/outcomeWords";
import { nameDeciders } from "../gates/people";
import { privateNote } from "../gates/privateNote";
import type { Actions } from "../home/bidState";
import { capital, countWord } from "../home/homeWords";
import { newerOf } from "./newerVersion";
import type { PageMoment, RequirementGate } from "./pageMoment";
import { isLive, isMarked, needsLook } from "./rowWords";

// The Requirements page's title, the sentence under it and its button, for each
// moment pageMoment.ts knows.
//
// Three rules run through all of it, and titleWords.test.ts walks every
// combination for them:
// - the band is there only when this person can do the thing now;
// - the lead claims only what the rows prove. That TenderOS took 38 out and
//   checked each mandatory one is said of a list nobody has touched;
// - what TenderOS does now is said only of a run that is going.

export interface TitleButton {
  words: string;
  to: string;
  primary: boolean;
}

export interface TitleWords {
  line: LargeLine;
  lead: Rich;
  // The review was opened again: who sent it back, and their note.
  before: { words: string; note: string | null } | null;
  // The sign-off's note, which this reading looks for. A note of this review's
  // own is with the rest of what became of it (gates/GateOutcome.tsx).
  note: { label: string | null; text: string } | null;
  // The lead says who decided and when, so nothing else does.
  saysWho: boolean;
  button: TitleButton | null;
}

export interface TitleFacts {
  bid: BidListItemResponse;
  moment: PageMoment;
  // Every requirement, those set aside too.
  all: readonly RequirementResponse[];
  // The latest run's reviews.
  gates: readonly GateResponse[];
  // Every version of the bid's files; null when they were not read.
  docs: readonly DocumentResponse[] | null;
  actions: Actions;
  // The person's first name; null when they have none.
  name: string | null;
  myId: string | null;
  // The api's role table; null when it is not to hand.
  roles: readonly RolePermissionsResponse[] | null;
  view?: DateView;
}

// ------------------------------------------------------------ small words

const Word = (count: number) => capital(countWord(count));
const requirements = (count: number) =>
  `${countWord(count)} ${count === 1 ? "requirement" : "requirements"}`;
// "all 38", "both", "it".
const allThem = (count: number) =>
  count === 1 ? "it" : count === 2 ? "both" : `all ${countWord(count)}`;
const them = (count: number) => (count === 1 ? "it" : "them");

// "Two still need a look."
export const stillNeed = (count: number) =>
  `${Word(count)} still ${count === 1 ? "needs" : "need"} a look.`;

const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

const HOME_SAYS = "Home will say when the next one needs you.";

// ------------------------------------------------------------ the counts

export interface Counts {
  // Live, mandatory, and those that need a look; the last of them because of
  // what became of their file.
  live: number;
  mandatory: number;
  look: number;
  marked: number;
}

export function countsOf(all: readonly RequirementResponse[]): Counts {
  const live = all.filter(isLive);
  return {
    live: live.length,
    mandatory: live.filter((one) => one.mandatory).length,
    look: live.filter(needsLook).length,
    marked: live.filter(isMarked).length,
  };
}

// Nobody has changed, confirmed, joined, split or set aside anything, so the
// list is as TenderOS took it out.
const isFresh = (all: readonly RequirementResponse[]) =>
  all.every((one) => isLive(one) && one.last_review == null);

// ", 24 of them mandatory", ", none of them mandatory", ", all of them mandatory".
function mandatoryPart({ live, mandatory }: Counts): string {
  if (mandatory === 0) return ", none of them mandatory";
  if (mandatory === live)
    return live === 2 ? ", both of them mandatory" : ", all of them mandatory";
  return `, ${countWord(mandatory)} of them mandatory`;
}

// ------------------------------------------------------------ the title

const CLOSED: Readonly<Record<Exclude<TenderStatus, "created">, string>> = {
  submitted: "This bid was submitted.",
  won: "Your team won this bid.",
  lost: "This bid was lost.",
  withdrawn: "This bid was withdrawn.",
};

export function titleWords(facts: TitleFacts): TitleWords {
  const { bid, moment, all, actions, name, myId } = facts;
  const counts = countsOf(all);
  const mayChange = actions.has("review_requirements");
  const canStart = actions.has("create_bid");
  const toBid = `/tenders/${bid.id}`;
  const base = { before: null, note: null, saysWho: false, button: null };
  const goToBid: TitleButton = { words: "Go to the bid", to: toBid, primary: false };

  switch (moment.is) {
    case "closed":
      return {
        ...base,
        line: theirs(CLOSED[bid.status as keyof typeof CLOSED] ?? "This bid is closed."),
        lead: [
          all.length === 0
            ? "Nothing was taken out of its tender."
            : "The bid is closed, so nothing here can be changed.",
        ],
      };

    case "signed_off":
      return {
        ...base,
        line: theirs("This bid is signed off."),
        lead: [
          counts.live === 0
            ? "No requirement is left on its list, and that cannot be changed after the sign-off."
            : counts.live === 1
              ? "This is its one requirement as it is now. It cannot be changed after the sign-off."
              : `These are its ${countWord(counts.live)} requirements as they are now. They cannot be changed after the sign-off.`,
        ],
      };

    case "nothing": {
      if (moment.run === "ended") {
        return {
          ...base,
          line: theirs("TenderOS did not get through the tender."),
          lead: [
            bid.outcome?.kind === "cancelled"
              ? "The last run was cancelled before the list was ready."
              : "The last run stopped before the list was ready.",
            canStart
              ? " The bid's page says why, and starts a new one."
              : " The bid's page says why.",
          ],
          button: { ...goToBid, primary: true },
        };
      }
      const words = "nothing is taken out of this tender yet.";
      const starts = whoMay(facts.roles, "create_bid");
      const does =
        "TenderOS reads every page and lists what the tender asks of you, each with the page it came from.";
      return {
        ...base,
        line: theirs(canStart && name !== null ? `${name}, ${words}` : capital(words)),
        lead: canStart
          ? [`Start the run, and ${does}`]
          : [`When the run starts, ${does}`, starts === null ? "" : ` ${starts} can start it.`],
        button: canStart ? { words: "Go to the bid and start", to: toBid, primary: true } : null,
      };
    }

    case "reading":
      return moment.again === null
        ? { ...base, ...readingWords(facts, mayChange) }
        : { ...base, ...readingAgain(facts, moment.again) };

    case "not_opened":
      return {
        ...base,
        line: theirs("The review did not open."),
        lead: [
          "The last run ended before this review could open. The list below is what is on the bid now.",
          " The bid's page says what happened.",
          ...markedAfter(facts, counts),
        ],
        button: startAgain(facts, counts) ?? goToBid,
      };

    case "lapsed":
      return {
        ...base,
        line: theirs("This review is closed."),
        lead: ["The run ended before anybody had decided it. The bid's page says how."],
        button: goToBid,
      };

    case "between":
      return {
        ...base,
        line: theirs("TenderOS carries on with this bid."),
        lead: [HOME_SAYS],
        button: { words: "Back to Home", to: "/", primary: false },
      };

    case "open":
      return openWords(facts, moment.gate, counts);

    case "decided": {
      const { gate } = moment;
      // A file replaced since then is news: it holds up the sign-off.
      if (moment.runIsGoing && gate.status === "approved" && counts.marked > 0) {
        return {
          ...base,
          line: lookAgainLine(counts.marked, mayChange, name),
          lead: [...replacedLead(facts, mayChange), ...stoodWords(facts, gate, true)],
        };
      }
      return {
        ...base,
        line: theirs(outcomeWords(gate, myId)?.title ?? "This review is closed."),
        ...afterwards(facts, gate, counts, moment.runIsGoing),
      };
    }
  }
}

// ------------------------------------------------------------ reading

function readingWords(facts: TitleFacts, mayChange: boolean): Pick<TitleWords, "line" | "lead"> {
  const { bid, all, name } = facts;
  const parts = bid.run?.extraction ?? null;
  const progress: Rich =
    parts === null || parts.total === 0
      ? []
      : parts.done < parts.total
        ? [{ b: `${parts.done} of ${parts.total} parts read.` }, " "]
        : [
            {
              b: parts.total === 1 ? "The one part is read." : `All ${parts.total} parts are read.`,
            },
            " TenderOS is checking the mandatory requirements against their pages. ",
          ];
  const read = parts !== null && parts.total > 0 && parts.done >= parts.total;
  return {
    line: theirs(
      mayChange && name !== null
        ? `TenderOS is reading the tender, ${name}.`
        : "TenderOS is reading the tender.",
    ),
    lead: [
      ...progress,
      join(
        !read && "What the tender asks of you is listed here when all of it is read.",
        "You can close this page. Home will say when it is your move.",
        olderList(all),
      ),
    ],
  };
}

const olderList = (all: readonly RequirementResponse[]) =>
  all.length > 0 && "Below is the list from the last run. It can change until this is done.";

function readingAgain(
  facts: TitleFacts,
  by: GateResponse,
): Pick<TitleWords, "line" | "lead" | "note"> {
  const { bid, all, gates, myId, view } = facts;
  const isMine = myId !== null && by.decided_by === myId;
  const note = outcomeWords(by, myId)?.note ?? null;
  const from =
    by.gate_type === "final_readiness" ? redoSentence(bid, "working", gates, view) : null;
  return {
    line: theirs("TenderOS is reading the tender again."),
    lead: [
      join(
        from,
        note?.label != null && `It looks for what ${isMine ? "your" : "the"} note says.`,
        isMine
          ? "Everything you changed or set aside stays as you left it, and this review opens again when it is done."
          : "Everything that was changed or set aside stays as it was left, and this review opens again when it is done.",
        all.length > 0 && "Until then the list below can change.",
      ),
    ],
    note: by.gate_type === "final_readiness" ? note : null,
  };
}

// ------------------------------------------------------------ the review is open

function openWords(facts: TitleFacts, gate: RequirementGate, counts: Counts): TitleWords {
  const { all, actions, name, myId } = facts;
  const isMine = actions.has("review_requirements");
  const { live, look, marked } = counts;
  const before = openedAgain(facts, gate);
  const base = { before, note: null, saysWho: false, button: null };

  if (live === 0) {
    const sendsBack = gate.allowed_decisions.includes("request_changes");
    const say = !isMine
      ? ""
      : all.length > 0
        ? " Bring back what still counts, or finish the review with an empty list."
        : sendsBack
          ? " If that cannot be right, send the review back and say where to look, or stop the bid and add the right documents."
          : " If that cannot be right, stop the bid and add the right documents.";
    return {
      ...base,
      line: isMine ? mine(name, "", "the review needs you") : theirs("The review is waiting."),
      lead: [
        all.length > 0
          ? all.length === 1
            ? "The one requirement here is set aside, so nothing is left to confirm."
            : `${all.length === 2 ? "Both" : `All ${countWord(all.length)}`} requirements are set aside, so nothing is left to confirm.`
          : "TenderOS read the documents and found nothing that the tender asks of you.",
        say,
      ],
    };
  }

  if (look > 0 && look === marked) {
    return {
      ...base,
      line: lookAgainLine(marked, isMine, name),
      lead: [...replacedLead(facts, isMine), confirms(facts, gate, isMine, marked)],
    };
  }

  if (look > 0) {
    const words = `${requirements(look)} ${look === 1 ? "needs" : "need"} a look`;
    return {
      ...base,
      line: isMine
        ? mine(name, "", words)
        : theirs(`${capital(requirements(look))} still ${look === 1 ? "needs" : "need"} a look.`),
      lead: [listLead(facts, counts), confirms(facts, gate, isMine, live)],
    };
  }

  // Each has had somebody's yes already, so what is left is the review's.
  if (all.every((one) => !isLive(one) || one.human_reviewed)) {
    const looked =
      live === 1
        ? `Somebody has looked at the one requirement, and it is ${counts.mandatory === 1 ? "mandatory" : "optional"}.`
        : `Somebody has looked at ${live === 2 ? "both" : `all ${countWord(live)}`} requirements${mandatoryPart(counts)}.`;
    return {
      ...base,
      line: isMine
        ? mine(name, "", "the review needs your yes")
        : theirs("The review is waiting for a yes."),
      lead: [looked, isMine ? " Finish the review when you are ready." : ""],
    };
  }

  const took = tookThemOut(facts, counts);
  const finish =
    took === null
      ? " Finish the review when you are ready."
      : ` Read ${them(live)} through, then finish the review.`;
  return {
    ...base,
    line: isMine
      ? mine(name, "", `${requirements(live)} ${live === 1 ? "needs" : "need"} your yes`)
      : theirs(`${capital(requirements(live))} ${live === 1 ? "is" : "are"} waiting for a yes.`),
    lead: [
      took ?? join(howMany(counts), "Nothing is left to look at."),
      isMine ? finish : confirms(facts, gate, isMine, live),
    ],
  };

  // Who opened it again, and what they wrote.
  function openedAgain(all: TitleFacts, now: RequirementGate): TitleWords["before"] {
    const from = all.gates.find((one) => one.gate_id === now.reopened_from_gate_id);
    if (from === undefined) return null;
    const by = from.decided_by_name ? ` by ${from.decided_by_name}` : "";
    const withheld = privateNote(from);
    const written = from.decision_payload?.notes;
    const note =
      withheld ?? (typeof written === "string" && written.trim() !== "" ? written : null);
    const what =
      from.gate_type === "final_readiness"
        ? `The sign-off was sent back to Requirements${by}`
        : from.decided_by !== null && from.decided_by === myId
          ? "You sent this review back"
          : `This review was sent back${by}`;
    return {
      words: note === null || withheld !== null ? `${what}.` : `${what} with this note:`,
      note,
    };
  }
}

// " Asha Rao or Vikram Menon confirms them.", for somebody who may not.
function confirms(
  facts: TitleFacts,
  gate: RequirementGate,
  isMine: boolean,
  count: number,
): string {
  if (isMine) return "";
  const people = nameDeciders(gate.deciders ?? [], facts.myId);
  // "... and 2 others confirm them."
  if (people !== "") {
    return ` ${people} ${/ others?$/.test(people) ? "confirm" : "confirms"} ${them(count)}.`;
  }
  const may = whoMay(facts.roles, "review_requirements");
  return may === null ? "" : ` ${may} confirms ${them(count)}.`;
}

const howMany = (counts: Counts) =>
  counts.live === 1
    ? `There is one requirement, and it is ${counts.mandatory === 1 ? "mandatory" : "optional"}.`
    : `There are ${countWord(counts.live)} requirements${mandatoryPart(counts)}.`;

// Some need a look: what TenderOS did, as far as the rows prove it.
function listLead(facts: TitleFacts, counts: Counts): string {
  const { all } = facts;
  const { live, mandatory, look, marked } = counts;
  const took = `TenderOS took ${requirements(live)} out of the tender`;
  if (marked === 0 && isFresh(all)) {
    const must = all.filter((one) => one.mandatory);
    const unchecked = must.filter((one) => one.needs_look === "not_checked").length;
    const match = must.filter((one) => one.verified).length;
    const differ = look - unchecked;
    // Every mandatory one is in one of the three, or less is said.
    if (match + differ + unchecked === mandatory) {
      if (live === 1) {
        return `${took}, and it is mandatory. ${unchecked === 1 ? "TenderOS could not check it." : "It does not match its page."}`;
      }
      const first = `${took}${mandatoryPart(counts)}`;
      if (unchecked === 0) {
        const each =
          mandatory === 1 ? "that one" : mandatory === live ? "each one" : "each mandatory one";
        const left =
          mandatory === 1
            ? "It does not match."
            : `${Word(differ)} ${differ === 1 ? "does" : "do"} not match.`;
        return `${first}, and checked ${each} against its page. ${left}`;
      }
      if (mandatory === 1) return `${first}. It could not check that one.`;
      return `${first}. ${checkedPart(match, differ, unchecked)}`;
    }
  }
  const files =
    marked > 0 &&
    `${Word(marked)} of them ${marked === 1 ? "needs" : "need"} it because of what became of ${marked === 1 ? "its file" : "their files"}, and ${marked === 1 ? "blocks" : "block"} the sign-off until somebody has looked.`;
  return join(howMany(counts), stillNeed(look), files);
}

// "20 of those match their page, three do not, and one it could not check."
function checkedPart(match: number, differ: number, unchecked: number): string {
  const could = `${countWord(unchecked)} it could not check`;
  if (match > 0) {
    const matching = `${Word(match)} of those ${match === 1 ? "matches its" : "match their"} page`;
    return differ > 0
      ? `${matching}, ${countWord(differ)} ${differ === 1 ? "does" : "do"} not, and ${could}.`
      : `${matching}, and ${could}.`;
  }
  return differ > 0
    ? `${Word(differ)} of those ${differ === 1 ? "does not match its" : "do not match their"} page, and ${could}.`
    : "It could not check any of those.";
}

// Nothing needs a look, and every mandatory one was found on its page. Null
// when the rows do not prove it.
function tookThemOut(facts: TitleFacts, counts: Counts): string | null {
  const { all } = facts;
  const { live, mandatory } = counts;
  if (!isFresh(all) || !all.every((one) => !one.mandatory || one.verified)) return null;
  if (live === 1) {
    return mandatory === 1
      ? "TenderOS took it out of the tender. It is mandatory, and it matches its page."
      : "TenderOS took it out of the tender. It is optional.";
  }
  const took = `TenderOS took them out of the tender${mandatoryPart(counts)}`;
  if (mandatory === 0) return `${took}.`;
  if (mandatory === 1) return `${took}, and that one matches its page.`;
  return `${took}, and every ${mandatory === live ? "" : "mandatory "}one matches its page.`;
}

// ------------------------------------------------------------ a file was replaced

function lookAgainLine(count: number, isMine: boolean, name: string | null): LargeLine {
  const words = `${requirements(count)} ${count === 1 ? "needs" : "need"} another look`;
  return isMine ? mine(name, "", words) : theirs(`${capital(words)}.`);
}

// "Annexure_A_technical.pdf was replaced on 21 Dec, and these came from the old
// version. Go through them here. Until then they block the sign-off."
function replacedLead(facts: TitleFacts, isMine: boolean): Rich {
  const marked = facts.all.filter(isMarked);
  const one = marked.length === 1;
  const go = isMine
    ? ` ${one ? "Look at it" : "Go through them"} here. Until then ${one ? "it blocks" : "they block"} the sign-off.`
    : ` ${one ? "It blocks" : "They block"} the sign-off until somebody has looked.`;
  const files = replacedFiles(marked);
  if (files === null) {
    return [{ b: `What ${one ? "it was" : "they were"} read from has changed.` }, go];
  }
  const these = one ? "this one" : "these";
  if (files.length > 1) {
    return [
      { b: `${Word(files.length)} files were replaced,` },
      ` and ${these} came from the old versions.`,
      go,
    ];
  }
  const [file] = files;
  const newer = facts.docs === null ? null : newerOf(facts.docs, file.id);
  const when = newer === null ? "" : ` ${formatWhen(newer.next.created_at, "day", facts.view)}`;
  return [
    { b: `${file.filename} was replaced${when},` },
    ` and ${these} came from the old version.`,
    go,
  ];
}

// The files, when that is why every one of these is marked; else null.
function replacedFiles(
  marked: readonly RequirementResponse[],
): { id: string; filename: string }[] | null {
  const files = new Map<string, string>();
  for (const one of marked) {
    if (one.source_mark_reason !== "replaced") return null;
    const old = (one.citations ?? []).filter((place) => place.document_superseded === true);
    if (old.length === 0) return null;
    for (const place of old) files.set(place.document_id, place.document_filename);
  }
  return files.size === 0 ? null : [...files].map(([id, filename]) => ({ id, filename }));
}

// ------------------------------------------------------------ after the review

// The review this one was opened again for, if the sign-off began it: a review
// that came back from the sign-off can be sent back here once more.
export function isRedo(gate: GateResponse, gates: readonly GateResponse[]): boolean {
  const seen = new Set<string>();
  let from = gate.reopened_from_gate_id ?? null;
  while (from !== null && !seen.has(from)) {
    seen.add(from);
    const before = gates.find((one) => one.gate_id === from);
    if (before === undefined) return false;
    if (before.gate_type === "final_readiness") return true;
    from = before.reopened_from_gate_id ?? null;
  }
  return false;
}

// No other review has opened since this one was decided, but for the spend cap:
// what the run does then is what follows from this review.
function isNext(gate: RequirementGate, gates: readonly GateResponse[]): boolean {
  const decided = Date.parse(gate.decided_at ?? gate.requested_at);
  return !gates.some(
    (one) => one.gate_type !== "cost_budget" && Date.parse(one.requested_at) > decided,
  );
}

// Those the review was decided with and nobody had looked at. One brought back
// since, or marked since, was not among them.
function leftUnlooked(facts: TitleFacts, gate: RequirementGate): number {
  const decided = Date.parse(gate.decided_at ?? gate.requested_at);
  return facts.all.filter(
    (one) =>
      needsLook(one) &&
      !isMarked(one) &&
      (one.last_review == null || Date.parse(one.last_review.at) < decided),
  ).length;
}

// In bold: it is what a person who comes back has to know.
function stoodWords(facts: TitleFacts, gate: RequirementGate, others = false): Rich {
  const left = leftUnlooked(facts, gate);
  if (left === 0) return [];
  const which = `${Word(left)}${others ? ` ${left === 1 ? "other" : "others"}` : ""}`;
  return [
    " ",
    {
      b: `${which} ${left === 1 ? "was" : "were"} taken as ${left === 1 ? "it" : "they"} stood, without a look.`,
    },
  ];
}

// The list is the one that was decided: none came or went since.
function isTheSameList(facts: TitleFacts, gate: RequirementGate): boolean {
  const decided = Date.parse(gate.decided_at ?? gate.requested_at);
  const moved = new Set(["set_aside", "brought_back", "joined", "split"]);
  return !facts.all.some(
    ({ last_review: last }) =>
      last != null && moved.has(last.what) && Date.parse(last.at) > decided,
  );
}

function markedAfter(facts: TitleFacts, counts: Counts): Rich {
  const { marked } = counts;
  if (marked === 0) return [];
  const one = marked === 1;
  const because =
    replacedFiles(facts.all.filter(isMarked)) === null
      ? `${Word(marked)} came from a file that has changed`
      : `${Word(marked)} came from a file that was replaced`;
  return [
    " ",
    { b: because },
    `, and ${one ? "blocks" : "block"} the sign-off until somebody has looked${startAgain(facts, counts) === null ? "" : " or a new run has read the new version"}.`,
  ];
}

// A new run reads the version that took a file's place, once it has been
// parsed, and only when none is going.
function startAgain(facts: TitleFacts, counts: Counts): TitleButton | null {
  const { bid, docs, all, actions } = facts;
  if (counts.marked === 0 || docs === null || runIsGoing(bid)) return null;
  if (!actions.has("create_bid")) return null;
  const files = replacedFiles(all.filter(isMarked));
  const ready =
    files !== null &&
    files.every((file) => newerOf(docs, file.id)?.current.parse_status === "parsed");
  return ready
    ? { words: "Start a new run on the bid's page", to: `/tenders/${bid.id}`, primary: false }
    : null;
}

function afterwards(
  facts: TitleFacts,
  gate: RequirementGate,
  counts: Counts,
  going: boolean,
): Pick<TitleWords, "lead" | "saysWho" | "button"> {
  const { bid, gates, actions, myId, view = {} } = facts;
  const toBid = `/tenders/${bid.id}`;
  const goToBid: TitleButton = { words: "Go to the bid", to: toBid, primary: false };
  const { live } = counts;
  const files = markedAfter(facts, counts);
  const again = startAgain(facts, counts);

  if (gate.decision_payload?.closed_by === "run_cancelled") {
    return {
      lead: [
        live === 0 ? "" : "The list below is what is on the bid now. ",
        "The bid's page says what happened.",
        ...files,
      ],
      saysWho: false,
      button: again ?? goToBid,
    };
  }

  if (gate.status === "rejected") {
    const left = leftUnlooked(facts, gate);
    return {
      lead: [
        "Everything TenderOS found is still here.",
        left === 0 ? "" : ` ${Word(left)} ${left === 1 ? "was" : "were"} left without a look.`,
        ...files,
      ],
      saysWho: false,
      button:
        !going && actions.has("create_bid")
          ? { words: "Start again from the bid's page", to: toBid, primary: false }
          : null,
    };
  }

  const atTheCap = going && bid.run?.step === "awaiting_cost_budget_review";
  const CAP =
    "This run has reached its spend cap, and somebody has to decide whether it goes on. The bid's page says who.";

  // Sent back. While it is read again the page is in another moment, so here the
  // run waits at the spend cap, or is over.
  if (gate.status === "changes_requested") {
    return {
      lead: [
        going
          ? atTheCap
            ? CAP
            : HOME_SAYS
          : "The run ended before it had read the tender again. The bid's page says how.",
        ...files,
      ],
      saysWho: false,
      button: again ?? goToBid,
    };
  }

  // Approved.
  const stood = stoodWords(facts, gate);
  const none = live === 0;
  const isMine = myId !== null && gate.decided_by === myId;
  const when = formatWhen(gate.decided_at, "day", view);
  const who = isMine ? "You" : (gate.decided_by_name ?? null);
  // "Confirmed" is a person's word for each of them: with some taken as they
  // stood, and with none left, only the review is said to be finished.
  const which = isTheSameList(facts, gate) ? allThem(live) : them(live);
  const did =
    none || stood.length > 0 || counts.marked > 0
      ? who === null
        ? `This review was finished ${when}.`
        : `${who} finished this review ${when}.`
      : who === null
        ? `${capital(which)} ${live === 1 ? "was" : "were"} confirmed ${when}.`
        : `${who} confirmed ${which} ${when}.`;

  if (!going) {
    return {
      lead: [
        did,
        ...stood,
        none ? " No requirement is left on the list." : "",
        " The run has ended since, and the bid's page says how.",
        ...files,
      ],
      saysWho: true,
      button: again ?? goToBid,
    };
  }
  if (atTheCap) return { lead: [CAP, ...stood], saysWho: false, button: goToBid };

  // The next thing to do, unless a row that needs a look has that button.
  const primary = counts.look === 0;
  const toHome: TitleButton = { words: "Back to Home", to: "/", primary };
  if (none) {
    return {
      lead: [`No requirement is left on the list. TenderOS carries on with this bid. ${HOME_SAYS}`],
      saysWho: false,
      button: toHome,
    };
  }
  const step = bid.run?.step ?? null;
  const against = live === 1 ? "the one requirement" : allThem(live);
  if (step === "running_specialists" && isNext(gate, gates)) {
    return {
      lead: [
        isRedo(gate, gates)
          ? `TenderOS now checks compliance against ${against} and proposes a team again. The pricing stands as it was approved. ${HOME_SAYS}`
          : `TenderOS now checks compliance against ${against}, proposes a team and checks your pricing, all at the same time. ${HOME_SAYS}`,
        ...stood,
      ],
      saysWho: false,
      button: toHome,
    };
  }
  if (step === "running_specialists" || step === "awaiting_requirement_review") {
    return {
      lead: [`TenderOS carries on with this bid. ${HOME_SAYS}`, ...stood],
      saysWho: false,
      button: toHome,
    };
  }
  // A later step: compliance has been checked.
  return {
    lead: [
      did,
      ...stood,
      actions.has("review_requirements")
        ? " You can still change one. If you change what it says, its compliance answer is asked again, and only that one."
        : "",
    ],
    saysWho: true,
    button: { words: "Go to compliance", to: `${toBid}/${STEP_PATH.compliance}`, primary },
  };
}
