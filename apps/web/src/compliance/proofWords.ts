import type {
  ComplianceResponse,
  ComplianceTraceResponse,
  EvidenceTraceResponse,
  TextRestrictedTo,
} from "../api/client";
import {
  CONTACT_HIDDEN_WORDS,
  changedWords,
  placeInFile,
  projectWords,
} from "../documents/sourceWords";
import type { DocumentPlace } from "../documents/sourceWords";
import { formatDayInFull } from "../format/date";
import type { DateView } from "../format/date";
import { countWord } from "../home/homeWords";
import type { AnswerMode, AnswerRow } from "./answers";
import { isMine } from "./answerWords";
import type { Reader } from "./answerWords";
import { mayDo } from "./closedAnswers";
import { proofCounts } from "./consequence";

// What the sheet "You have" says: of each proof, of several together, and where
// there is none. HaveSheet.tsx draws it.
//
// Whether a proof counts is the api's, judged at the moment it was asked for. A
// file that was replaced, or a text that has gone from it, still counts: the
// sheet says what happened, and not that it stopped counting.

// ------------------------------------------------------------ one proof

export interface ProofWords {
  // Said before its words: why it does not count, or what has become of it.
  first: { words: string; counts: boolean } | null;
  // Its words. Null when there are none to show, and `instead` says why.
  text: string | null;
  instead: string | null;
  // "Contact details hidden."
  hidden: string | null;
  // At the foot: "Nagpur Metro, Reach 2", its file, and what else is known.
  title: string | null;
  file: string | null;
  facts: string[];
  place: DocumentPlace;
  // The api gives this person the file.
  canOpen: boolean;
}

const no = (words: string) => ({ words, counts: false });

// The api judges a proof by the day in UTC (evidence_validity.py).
const todayOf = ({ now = new Date() }: DateView) => now.toISOString().slice(0, 10);

function firstOf(proof: EvidenceTraceResponse, place: DocumentPlace, view: DateView) {
  const until = proof.valid_until ?? null;
  switch (proof.validity_status) {
    case "expired": {
      const ended = until !== null && until < todayOf(view) ? formatDayInFull(until) : null;
      return no(ended === null ? "This is marked as run out." : `This ran out on ${ended}.`);
    }
    case "invalid":
      return no("This was archived in your library, so it does not count.");
    case "unknown":
      return no("This is not in your library any more, so it does not count.");
    case "valid": {
      if (!proof.verified) {
        const what = proof.source_kind === "employee" ? "this profile" : "this";
        return no(`Nobody has verified ${what} yet, so it does not count.`);
      }
      const changed = changedWords(place);
      return changed === null ? null : { words: changed, counts: true };
    }
    default:
      return no("This does not count as proof.");
  }
}

const WITHHELD: Readonly<Record<TextRestrictedTo, string>> = {
  pricing: "Only the people who see your prices can read this.",
  money_papers: "Only the people who open your money papers can read this.",
  personal_details: "Only the people who see personal details can read this.",
  nobody: "This text cannot be shown.",
};

// `alone`: it is the only one on the sheet, whose head says where it is.
export function proofWords(
  proof: EvidenceTraceResponse,
  { alone, view = {} }: { alone: boolean; view?: DateView },
): ProofWords {
  const place: DocumentPlace = {
    ...proof,
    document_id: proof.document_id ?? "",
    document_filename: proof.document_filename ?? "",
  };
  const isWithheld = proof.text_withheld === true;
  const isMasked = proof.contact_details_masked === true;
  const text = proof.excerpt?.trim() || null;
  // The file is refused to the same people as the text, or a part of it.
  const canOpen = proof.document_id !== null && !isWithheld && !isMasked;

  // The button says the page. Anything else stands beside the file.
  const isSaid = alone || (canOpen && proof.page_num != null);
  const where = isSaid ? null : placeInFile(place);
  const file = [proof.document_filename, where].filter(Boolean).join(", ");

  const facts: string[] = [];
  const project = proof.past_project == null ? null : projectWords(proof.past_project);
  if (project !== null) facts.push(project);
  if (proof.validity_status === "valid") {
    const until = formatDayInFull(proof.valid_until);
    if (until !== null) facts.push(`Valid until ${until}.`);
  }

  return {
    first: firstOf(proof, place, view),
    text: isWithheld ? null : text,
    instead: isWithheld
      ? WITHHELD[proof.text_restricted_to ?? "nobody"]
      : text === null
        ? "No text was recorded."
        : null,
    hidden: isMasked && !isWithheld ? CONTACT_HIDDEN_WORDS : null,
    title: proof.knowledge_item_title,
    file: file === "" ? null : file,
    facts,
    place,
    canOpen,
  };
}

// More of one than this is shown only when a person asks for it.
export const LONGEST_EXCERPT = 600;

// ------------------------------------------------------------ all of them

export interface HavePart {
  // Which answer rests on these. Null when there is one part only.
  title: string | null;
  proofs: readonly EvidenceTraceResponse[];
}

// Those that count first.
const inOrder = (proofs: readonly EvidenceTraceResponse[]) => [
  ...proofs.filter(proofCounts),
  ...proofs.filter((proof) => !proofCounts(proof)),
];

const isSame = (
  some: readonly EvidenceTraceResponse[],
  others: readonly EvidenceTraceResponse[],
) => {
  const ids = new Set(some.map((proof) => proof.evidence_link_id));
  return ids.size === others.length && others.every((proof) => ids.has(proof.evidence_link_id));
};

// The proof of the answer in effect. A person's can rest on something else than
// TenderOS's latest answer does, and then both are here, each with whose it is.
// None at all: an empty list.
export function haveParts(
  { evidence, automated_evidence: latest }: ComplianceTraceResponse,
  { entry }: AnswerRow,
  reader: Reader,
): HavePart[] {
  if (isSame(evidence, latest)) {
    return evidence.length === 0 ? [] : [{ title: null, proofs: inOrder(evidence) }];
  }
  const whose = isMine(entry?.last_decision ?? null, reader) ? "Your answer" : "The answer";
  return [
    {
      title: evidence.length === 0 ? `${whose} rests on no proof.` : `${whose} rests on this`,
      proofs: inOrder(evidence),
    },
    {
      title: latest.length === 0 ? "TenderOS now names no proof." : "TenderOS now goes by this",
      proofs: inOrder(latest),
    },
  ];
}

// At the head of the sheet: where the one proof is, or how many there are.
// Nothing over two parts: each has a line of its own.
export function haveWhere(parts: readonly HavePart[]): string | null {
  if (parts.length !== 1) return null;
  const [{ proofs }] = parts;
  if (proofs.length === 1) return placeInFile(proofWords(proofs[0], { alone: true }).place);
  const files = new Set(proofs.map((proof) => proof.document_id ?? proof.evidence_link_id));
  if (files.size === proofs.length) return `${files.size} documents`;
  return `${proofs.length} places in ${files.size === 1 ? "one document" : `${countWord(files.size)} documents`}`;
}

// ------------------------------------------------------------ none

export interface NoProof {
  title: string;
  says: string;
}

const FOUND_NOTHING = "TenderOS found nothing in your library that shows this.";
// What can be put into the library today. A way to add a company's own documents
// is not there yet (KNOWN_LIMITATIONS.md).
const TAKES =
  "For now the library takes a capability statement, résumés and your people's certificates.";

export interface Library {
  // People's papers, and the company's own: two lists of roles.
  mayAdd: boolean;
  mayAddCompany: boolean;
  // Who may, for somebody who may not: "A bid manager or an admin". Null when
  // the role table is not to hand.
  who: string | null;
}

export function noProof(
  { entry }: AnswerRow,
  mode: AnswerMode,
  { mayAdd, mayAddCompany, who }: Library,
): NoProof {
  if (entry === null) {
    return mode === "kept"
      ? { title: "Not checked", says: "TenderOS did not check this one against your library." }
      : {
          title: "Not checked yet",
          says: "Your proof shows here once TenderOS has checked it.",
        };
  }
  // Nothing can be added for it any more.
  if (mode === "kept") return { title: "No proof", says: FOUND_NOTHING };
  const more = mayAdd
    ? `${TAKES} ${
        mode === "change"
          ? addAndCheck(entry)
          : `You can add ${mayAddCompany ? "one of those" : "a résumé or a certificate"}.`
      }`
    : who === null
      ? ""
      : `${who} can add to it.`;
  return { title: "You have nothing yet", says: `${FOUND_NOTHING} ${more}`.trim() };
}

// An answer that is closed to them they can have checked, and not change.
function addAndCheck(entry: ComplianceResponse): string {
  const check = "Add one of those and check this again.";
  return mayDo("change", entry)
    ? `${check} For anything else, change the answer and say why.`
    : check;
}
