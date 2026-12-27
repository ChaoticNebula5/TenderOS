import type {
  BidListItemResponse,
  DocumentResponse,
  PermissionAction,
  RolePermissionsResponse,
  SubmissionItemResponse,
} from "../../api/client";
import { restrictedBy, whoMay } from "../../bid/bidWords";
import { STEP_PATH } from "../../bid/trail";
import type { StepKey } from "../../bid/trail";
import { mine, theirs } from "../../bid/wordParts";
import type { LargeLine } from "../../bid/wordParts";
import { formatWhen } from "../../format/date";
import type { DateView } from "../../format/date";
import type { Actions } from "../../home/bidState";
import { capital, countWord } from "../../home/homeWords";
import { isActiveRunStatus } from "../../status/runStatuses";
import { hasFailed, hasNoText, hasProblem, isNotInBid, isParsing } from "./fileWords";
import { optionalOpen, requiredMissing, requiredToLookAt, wasReplaced } from "./itemWords";
import type { PageFile } from "./versions";

// The Documents page's title, the sentence under it and their buttons. One
// thing at a time: the first case that is true is the one that is said.
//
// Two rules run through all of it, and titleWords.test.ts walks every
// combination for them:
// - the band and the person's name are there only when this person can do the
//   thing now. Otherwise the same words are plain and have no name;
// - nothing is said that some case makes false. A signed-off bid is blocked by
//   nothing, and a closed one asks nothing.

// A sentence with bold runs, and with words that differ where there is nothing
// to drag a file from (a phone, a tablet): the stylesheet shows one of the two.
export type Sentence = readonly (string | { b: string } | { drop: string; add: string })[];

export const sentenceText = (sentence: Sentence, touch = false): string =>
  sentence
    .map((part) =>
      typeof part === "string" ? part : "b" in part ? part.b : touch ? part.add : part.drop,
    )
    .join("");

export type TitleButton = { words: string; primary: boolean } & (
  | { kind: "link"; to: string }
  | { kind: "replace" | "remove" | "read_again" | "say_kind" | "open"; doc: DocumentResponse }
  | { kind: "go_through" | "check_again" }
);

// Which case it is: what a test and the page's one announcement go by.
export type TitleCase =
  | "problem"
  | "sending"
  | "no_files"
  | "no_tender"
  | "not_in_bid"
  | "run_reading"
  | "parsing"
  | "before_run"
  | "missing"
  | "look_again"
  | "settled";

export interface TitleWords {
  is: TitleCase;
  line: LargeLine;
  sentence: Sentence;
  buttons: TitleButton[];
}

export interface TitleFacts {
  bid: BidListItemResponse;
  actions: Actions;
  // The person's first name; null when they have none.
  name: string | null;
  // The api's role table; null when it is not to hand.
  roles: readonly RolePermissionsResponse[] | null;
  // In the page's order, the client's before ours.
  files: readonly PageFile[];
  // In the page's order; null when the list could not be read.
  items: readonly SubmissionItemResponse[] | null;
  // Whether a run has read the tender (tenderRead.ts); null when nothing says.
  read: boolean | null;
  // This tab's files to this bid that have not ended yet.
  sending: number;
  view?: DateView;
}

// ------------------------------------------------------------ small words

const Word = (count: number) => capital(countWord(count));
const many = (count: number, one: string, more: string) =>
  `${countWord(count)} ${count === 1 ? one : more}`;
const files_ = (count: number) => many(count, "file", "files");
const things = (count: number) => many(count, "thing", "things");

const named = (name: string | null, words: string) => (name === null ? words : `${words}, ${name}`);

// "One file is going in, Asha."
const working = (name: string | null, words: string) => theirs(`${named(name, capital(words))}.`);

// Marked when the move is this person's; else plain words with no name.
const maybeMine = (canDo: boolean, name: string | null, words: string): LargeLine =>
  canDo ? mine(name, "", words) : theirs(`${capital(words)}.`);

// "a.pdf", "a.pdf and b.pdf", "a.pdf, b.pdf and three more", each name bold.
// After "No run has read", the last two are joined by "or".
function names(docs: readonly DocumentResponse[], join: "and" | "or" = "and"): Sentence {
  const [a, b] = docs.map((doc) => ({ b: doc.filename }));
  if (docs.length === 1) return [a];
  if (docs.length === 2) return [a, ` ${join} `, b];
  return [a, ", ", b, ` ${join} ${countWord(docs.length - 2)} more`];
}

// After the first of several: "The other is marked below."
function othersBelow(count: number): string {
  if (count <= 1) return "";
  return count === 2 ? " The other is marked below." : ` ${Word(count - 1)} more are marked below.`;
}

const KEEP_OPEN = (count: number) =>
  count === 1
    ? "You can move around TenderOS while it goes. Just keep this tab open until it is in."
    : "You can move around TenderOS while they go. Just keep this tab open until they are in.";

const OPEN_IT: Readonly<Record<string, string>> = {
  rfp: "Open the tender",
  amendment: "Open the corrigendum",
  clarification: "Open the answers",
  annexure: "Open the annexure",
};

// ------------------------------------------------------------ a file that could not be read

interface Problem {
  // What is wrong, and all that a person who cannot act reads of it.
  what: Sentence;
  advice: string;
  // "Until you replace it or remove it", before "it blocks the sign-off".
  until: string;
  buttons: ("replace" | "remove" | "read_again" | "say_kind")[];
}

// The page's own words, by the api's code. The api's message says "Process the
// document again", and no button here is called that.
function problemOf(doc: DocumentResponse): Problem {
  const file = { b: doc.filename };
  if (hasNoText(doc)) {
    return {
      what: ["TenderOS found no text in ", file, "."],
      advice:
        " If it is a scan, a clearer copy may do. If it is one of ours, say what it is, and it needs no reading.",
      until: "Until then",
      buttons: ["replace", "say_kind"],
    };
  }
  switch (doc.failure_code) {
    case "FILE_PROTECTED":
      return {
        what: [file, " is protected with a password, so TenderOS cannot read it."],
        advice: "",
        until: "Until you replace it or remove it,",
        buttons: ["replace", "remove"],
      };
    case "FILE_UNREADABLE":
      return {
        what: [file, " could not be opened. It may be damaged."],
        advice: "",
        until: "Until you replace it or remove it,",
        buttons: ["replace", "remove"],
      };
    case "UNSUPPORTED_TYPE":
      return {
        what: ["TenderOS cannot read this type of file: ", file, "."],
        advice: " Put a PDF, Word (.docx) or Excel (.xlsx) copy in its place, or remove it.",
        until: "Until then",
        buttons: ["replace", "remove"],
      };
    case "TEXT_RECOGNITION_FAILED":
      return {
        what: ["The scanned pages in ", file, " could not be read."],
        advice: " A PDF with text in it is surest. You can also have it read again.",
        until: "Until it is read,",
        buttons: ["replace", "read_again"],
      };
    case "INTERNAL_ERROR":
      return {
        what: ["TenderOS had a problem while it read ", file, "."],
        advice: " Read it again first.",
        until: "Until it is read,",
        buttons: ["read_again", "replace"],
      };
    case "STORAGE_UNAVAILABLE":
      return {
        what: ["TenderOS could not fetch ", file, "."],
        advice: " Read it again first.",
        until: "Until it is read,",
        buttons: ["read_again", "replace"],
      };
    default:
      return {
        what: ["TenderOS could not read ", file, "."],
        advice: "",
        until: "Until it is read, replaced or removed,",
        buttons: ["read_again", "replace"],
      };
  }
}

const PROBLEM_BUTTON = {
  replace: "Replace the file",
  remove: "Remove it",
  read_again: "Read it again",
  say_kind: "Say what it is",
} as const;

// ------------------------------------------------------------ the title

const REVIEW_STEP: Readonly<Record<string, StepKey>> = {
  requirement_review: "requirements",
  compliance_review: "compliance",
  resource_selection: "team",
  commercial_approval: "pricing",
  finding_resolution: "final_check",
  final_readiness: "sign_off",
};

export const isSignedOff = (bid: BidListItemResponse) => bid.outcome?.kind === "signed_off";
export const isClosed = (bid: BidListItemResponse) => bid.status !== "created";
export const runIsGoing = (bid: BidListItemResponse) =>
  bid.run !== null && isActiveRunStatus(bid.run.status);

const WITHOUT_IT = " The bid is signed off without it.";
// To a person who may only look, when the role table cannot say who may do more.
const CANNOT_CHANGE = "Your role can read this page and cannot change it.";
const STILL_ADD: Sentence = [
  " You can still add a file or put a newer one in its place, because a client can send something late.",
];

export function titleWords(facts: TitleFacts): TitleWords {
  const { bid, actions, roles, read, sending, items } = facts;
  const closed = isClosed(bid);
  const signedOff = isSignedOff(bid);
  // A closed bid asks nothing of anybody, so no line of it has a name.
  const name = closed ? null : facts.name;
  const docs = facts.files.map(({ doc }) => doc);
  const canAdd = actions.has("upload_client_docs");
  const canTick = actions.has("review_requirements");
  const canStart = actions.has("create_bid");
  const who = (words: string, ...needed: PermissionAction[]) => {
    const may = whoMay(roles, ...needed);
    return may === null ? "" : ` ${may} ${words}`;
  };

  // ---------------------------------------- a file with a problem

  const problems = docs.filter(hasProblem);
  if (problems.length > 0) {
    const count = problems.length;
    const failed = problems.filter(hasFailed).length;
    const words =
      failed === count
        ? `${files_(count)} could not be read`
        : failed === 0
          ? count === 1
            ? "one file has no text in it"
            : `${files_(count)} have no text in them`
          : `${files_(count)} have a problem`;
    // The first one this person can put right, or the first of all.
    const mayFix = (doc: DocumentResponse) => canAdd && restrictedBy(doc, actions) === null;
    const fixable = problems.find(mayFix);
    const doc = fixable ?? problems[0];
    const { what, advice, until, buttons } = problemOf(doc);
    const needs = restrictedBy(doc, actions);
    const canHelp = who("can do that.", "upload_client_docs", ...(needs === null ? [] : [needs]));
    const sentence: (string | { b: string })[] = [...(what as (string | { b: string })[])];
    if (closed) {
      return {
        is: "problem",
        line: theirs(`${capital(words)}.`),
        sentence: ["This bid is closed. ", ...sentence, ...(canAdd ? STILL_ADD : [])],
        buttons: [],
      };
    }
    if (fixable !== undefined) {
      sentence.push(advice, signedOff ? WITHOUT_IT : ` ${until} it blocks the sign-off.`);
    } else {
      sentence.push(signedOff ? WITHOUT_IT : " Until it is put right, it blocks the sign-off.");
      sentence.push(canHelp);
    }
    sentence.push(othersBelow(count));
    // Files going in too, on a bid no run has read: the same tab is asked for.
    if (sending > 0 && read !== true) {
      sentence.push(
        ` ${Word(sending)} more ${sending === 1 ? "is" : "are"} going in. Keep this tab open until ${sending === 1 ? "it is" : "they are"}.`,
      );
    }
    return {
      is: "problem",
      line: maybeMine(fixable !== undefined, name, words),
      sentence,
      buttons:
        fixable === undefined
          ? []
          : buttons.map((kind, at) => ({
              kind,
              doc: fixable,
              words: PROBLEM_BUTTON[kind],
              primary: at === 0,
            })),
    };
  }

  // ---------------------------------------- files on their way

  // Only until the tender has been read. After that a file on its way is news
  // for its own row, and the title stays with what the person was doing.
  if (sending > 0 && read !== true) {
    return {
      is: "sending",
      line: working(name, `${files_(sending)} ${sending === 1 ? "is" : "are"} going in`),
      sentence: [KEEP_OPEN(sending)],
      buttons: [],
    };
  }

  // ---------------------------------------- nothing here, or nothing of the client's

  if (docs.length === 0) {
    if (closed || !canAdd) {
      return {
        is: "no_files",
        line: theirs(closed ? "This bid has no documents." : "This bid has no documents yet."),
        sentence: closed
          ? ["This bid is closed.", ...(canAdd ? [" You can still add a file."] : [])]
          : [who("can add them.", "upload_client_docs").trim() || CANNOT_CHANGE],
        buttons: [],
      };
    }
    return {
      is: "no_files",
      line:
        name === null
          ? { before: "This bid ", marked: "needs its documents", after: "." }
          : mine(name, "this bid ", "needs its documents"),
      sentence: [
        "Add the tender and everything that came with it: annexures, corrigenda, your price workbook. TenderOS reads each file as it arrives.",
      ],
      buttons: [],
    };
  }

  if (!closed && facts.files.every(({ list }) => list === "ours")) {
    return {
      is: "no_tender",
      line: canAdd
        ? name === null
          ? { before: "This bid ", marked: "needs the tender", after: "." }
          : mine(name, "this bid ", "needs the tender")
        : theirs("This bid needs the tender."),
      sentence: [
        "Every file here is one of ours.",
        canAdd
          ? " Add what the client sent, or say what a file is if TenderOS put it in the wrong list."
          : who("can add what the client sent.", "upload_client_docs"),
      ],
      buttons: [],
    };
  }

  // ---------------------------------------- a file no run has read

  const left = read === true ? docs.filter(isNotInBid) : [];
  if (left.length > 0) return notInBid(facts, left, { closed, signedOff, canStart, canAdd, name });

  // ---------------------------------------- work going on

  const going = runIsGoing(bid);
  const parsing = docs.filter(isParsing).length;
  if (going && read !== true && !closed) {
    return {
      is: "run_reading",
      line: working(name, "the run is reading the tender"),
      sentence: [
        "When it has, TenderOS writes the list of what this tender asks you to send. A file you add now may need a new run.",
      ],
      buttons: [],
    };
  }
  const reading = working(name, `TenderOS is reading ${files_(parsing)}`);
  if (parsing > 0 && (closed || read !== true)) {
    return {
      is: "parsing",
      line: reading,
      sentence: [closed ? "This bid is closed." : "A run can start when every file is read."],
      buttons: [],
    };
  }

  // ---------------------------------------- every file is read

  const count = docs.length;
  const allThere =
    count === 1
      ? "One file, and it is read."
      : `${Word(count)} files, ${count === 2 ? "both" : "all"} of them read.`;
  const whoAdds = whoMay(roles, "upload_client_docs");
  const readsOnly: TitleWords = {
    is: "settled",
    line: theirs(allThere),
    sentence: [
      whoAdds === null
        ? CANNOT_CHANGE
        : `${whoAdds} can add a file, or put a newer one in its place.`,
    ],
    buttons: [],
  };
  if (closed) {
    return {
      is: "settled",
      line: theirs(allThere),
      sentence: ["This bid is closed.", ...(canAdd ? STILL_ADD : [])],
      buttons: [],
    };
  }

  if (read === false) {
    if (!canAdd) return { ...readsOnly, is: "before_run" };
    const before = bid.run === null ? "" : "The last run ended before it had read the tender. ";
    const does =
      "TenderOS takes out every requirement and writes the list of what this tender asks you to send.";
    return {
      is: "before_run",
      line:
        count === 1
          ? maybeNamed(name, "the one file here is read")
          : maybeNamed(
              name,
              count === 2 ? "both files are read" : `all ${countWord(count)} files are read`,
            ),
      sentence: canStart
        ? [`${before}Start the run, and ${does}`]
        : [`${before}When the run starts, ${does}`, who("can start it.", "create_bid")],
      buttons: canStart
        ? [
            {
              kind: "link",
              words: "Go to the bid and start",
              primary: true,
              to: `/tenders/${bid.id}`,
            },
          ]
        : [],
    };
  }

  // ---------------------------------------- what the tender asks for

  const missing = items === null ? [] : requiredMissing(items);
  if (missing.length > 0) {
    const one = missing.length === 1;
    const words = `${things(missing.length)} ${one ? "is" : "are"} still missing`;
    const filesNow =
      parsing === 0
        ? "Every file is read."
        : `${Word(parsing)} ${parsing === 1 ? "file is" : "files are"} still being read.`;
    const onList = `${one ? "This is" : "These are"} on the tender's own list of what to send`;
    return {
      is: "missing",
      // The sign-off may have been given without these papers, so on a
      // signed-off bid they are not asked for again.
      line: maybeMine(canTick && !signedOff, name, words),
      sentence: [
        signedOff
          ? `${onList}. ${afterSignOff(missing, false)}`
          : `${onList}, and ${one ? "it" : "each one"} blocks the sign-off until somebody ticks it off.`,
        canTick ? "" : who(`can tick ${one ? "it" : "them"} off.`, "review_requirements"),
        // Last: before the papers, "These" would seem to mean the files.
        ` ${filesNow}`,
      ],
      buttons: canTick
        ? [{ kind: "go_through", words: one ? "Go to it" : "Go through them", primary: true }]
        : [],
    };
  }

  const look = items === null ? [] : requiredToLookAt(items, facts.files);
  if (look.length > 0) {
    const one = look.length === 1;
    const replaced = look.find((item) => wasReplaced(item, facts.files));
    const item = replaced ?? look[0];
    const what: Sentence =
      replaced !== undefined
        ? [{ b: item.name }, " was to be sent with a file that has been replaced."]
        : [{ b: item.name }, " is marked to be looked at again."];
    return {
      is: "look_again",
      // On a signed-off bid only a file that was replaced is this person's to
      // put right: a paper that is only marked may have been waived.
      line: maybeMine(
        canTick && (!signedOff || replaced !== undefined),
        name,
        `${things(look.length)} ${one ? "needs" : "need"} another look`,
      ),
      sentence: [
        ...what,
        signedOff
          ? ` ${afterSignOff([item], replaced !== undefined)}`
          : replaced !== undefined
            ? " Until somebody looks at it again, it blocks the sign-off."
            : " Until somebody does, it blocks the sign-off.",
        othersBelow(look.length),
        canTick ? "" : who("can tick this list.", "review_requirements"),
      ],
      buttons: canTick
        ? [
            {
              kind: "go_through",
              words: one ? "Choose its file" : "Go through them",
              primary: true,
            },
          ]
        : [],
    };
  }

  if (parsing > 0) {
    return {
      is: "parsing",
      line: reading,
      sentence: ["It takes a few minutes for a long file."],
      buttons: [],
    };
  }

  // ---------------------------------------- nothing is asked

  if (items === null || read === null) {
    return {
      is: "settled",
      line: canAdd ? working(name, "every file is read") : theirs(allThere),
      sentence: [
        items === null
          ? "What this tender asks you to send could not be read just now."
          : "Whether a run has read this tender could not be checked just now.",
      ],
      buttons: [{ kind: "check_again", words: "Check again", primary: false }],
    };
  }
  if (!canAdd) return readsOnly;
  const comes: Sentence = [
    "If the client sends a corrigendum, ",
    { drop: "drop", add: "add" },
    " it here and TenderOS reads it.",
  ];
  if (items.length === 0) {
    return {
      is: "settled",
      line: working(name, "everything is read"),
      sentence: ["The run found nothing on this tender that it asks you to send. ", ...comes],
      buttons: [],
    };
  }
  const end =
    optionalOpen(items, facts.files).length === 0
      ? "everything is in hand"
      : "nothing required is missing";
  return {
    is: "settled",
    line: theirs(
      name === null
        ? `Everything is read, and ${end}.`
        : `Everything is read, ${name}, and ${end}.`,
    ),
    sentence: comes,
    buttons: [],
  };
}

// What papers that are not in hand mean once the bid is signed off. The pack
// copies the file a paper has, whatever the paper says of itself, and leaves
// out one that was replaced: so "goes without" is said only when it does.
function afterSignOff(items: readonly SubmissionItemResponse[], replaced: boolean): string {
  const goesWithout = replaced || items.every((item) => item.matched_document_id === null);
  if (!goesWithout) return "The sign-off stands.";
  return `The sign-off stands, but the next pack goes without ${items.length === 1 ? "it" : "them"}.`;
}

// "Asha, all five files are read.": a name, and no mark, for nothing is asked.
const maybeNamed = (name: string | null, words: string): LargeLine =>
  theirs(name === null ? `${capital(words)}.` : `${name}, ${words}.`);

// ------------------------------------------------------------ files no run has read

function notInBid(
  facts: TitleFacts,
  left: readonly DocumentResponse[],
  is: {
    closed: boolean;
    signedOff: boolean;
    canStart: boolean;
    canAdd: boolean;
    name: string | null;
  },
): TitleWords {
  const { bid, actions, roles, view = {} } = facts;
  const { closed, signedOff, canStart, canAdd, name } = is;
  const one = left.length === 1;
  const doc = left[0];
  const partly = one && doc.extraction_state === "partly_read";
  const words = `${files_(left.length)} ${one ? "is" : "are"} not in this bid`;

  if (closed) {
    const which: Sentence = partly ? ["the rest of ", { b: doc.filename }] : names(left);
    return {
      is: "not_in_bid",
      line: theirs(`${capital(words)}.`),
      sentence: [
        "This bid is closed. While it is closed, no run can read ",
        ...which,
        ".",
        ...(canAdd ? STILL_ADD : []),
      ],
      buttons: [],
    };
  }

  // How it came to be unread. Several files may have come in several ways, so
  // for them only what is true of all is said.
  const startedAt = bid.run?.started_at ?? null;
  const file = { b: doc.filename };
  let how: Sentence;
  if (!one) {
    // "All of" only when a run has read a part of one of them: of files that no
    // run has opened, it would say that one had begun.
    how = left.some((each) => each.extraction_state === "partly_read")
      ? ["No run has read all of ", ...names(left), " yet."]
      : ["No run has read ", ...names(left, "or"), " yet."];
  } else if (partly) {
    const { parts_unread: unread, parts_total: all } = doc;
    how = [
      "A run has read only part of ",
      file,
      unread != null && all != null
        ? `: ${unread} of its ${all} parts ${unread === 1 ? "is" : "are"} left.`
        : ".",
    ];
  } else if (doc.supersedes_document_id != null) {
    how = [file, " is a newer version, and no run has read it yet."];
  } else if (startedAt !== null && Date.parse(doc.created_at) > Date.parse(startedAt)) {
    const when = formatWhen(doc.created_at, "day", view);
    how = [file, ` came in ${when}, after the last run had started.`];
  } else {
    how = ["No run has taken requirements from ", file, " yet."];
  }

  const going = runIsGoing(bid);
  const gate = bid.open_gate;
  const step = bid.run?.step ?? null;
  const mayStillRead =
    going &&
    gate === null &&
    (step === null || step === "planning" || step === "extracting_requirements");
  const it = one ? "it" : "them";
  const blocks = signedOff
    ? partly
      ? " The bid is signed off without the rest."
      : one
        ? WITHOUT_IT
        : " The bid is signed off without them."
    : ` Until then ${one ? "it blocks" : "they block"} the sign-off.`;
  const takes = `A new run ${partly ? "reads the rest" : `takes ${one ? "its" : "their"} requirements`}`;

  let then: string;
  if (left.every((each) => each.being_read === true)) {
    then = ` The run going now is reading ${it}.`;
  } else if (mayStillRead) {
    then = ` The run going now may still read ${it}.`;
  } else if (gate?.gate_type === "cost_budget") {
    // The spend cap is approved or stopped, never sent back.
    then = ` The run is waiting at its spend cap, and does not read ${it}. A new run does, once this one has ended.${blocks}`;
  } else if (gate !== null) {
    then = ` The run is waiting at a review. Sending the review back does not read ${one ? "this file" : "these files"}. A new run does, once this one has ended.${blocks}`;
  } else if (going) {
    then = ` The run going now does not read ${it}. A new one can start when this one has ended.${blocks}`;
  } else if (canStart) {
    then = ` ${takes}.${blocks}`;
  } else {
    const starts = whoMay(roles, "create_bid");
    then = ` ${takes}${starts === null ? "" : `, and ${starts.charAt(0).toLowerCase()}${starts.slice(1)} can start one`}.${blocks}`;
  }

  const buttons: TitleButton[] = [];
  if (canStart && !going) {
    buttons.push({
      kind: "link",
      words: "Start a new run on the bid's page",
      primary: true,
      to: `/tenders/${bid.id}`,
    });
  }
  if (gate !== null && !mayStillRead) {
    const at = REVIEW_STEP[gate.gate_type];
    // The spend cap is decided on the bid's own page, and pricing is closed to
    // a person who may not see it.
    const to =
      at === undefined || (at === "pricing" && !actions.has("view_pricing"))
        ? `/tenders/${bid.id}`
        : `/tenders/${bid.id}/${STEP_PATH[at]}`;
    buttons.push({ kind: "link", words: "See the review", primary: false, to });
  }
  // Of several files it would open only the first. Their names in the rows open
  // each of them.
  if (one && restrictedBy(doc, actions) === null) {
    buttons.push({
      kind: "open",
      words: OPEN_IT[doc.doc_type] ?? "Open the file",
      primary: false,
      doc,
    });
  }
  return {
    is: "not_in_bid",
    line: maybeMine(canStart && !going, name, `${words} yet`),
    sentence: [...how, then],
    buttons,
  };
}
