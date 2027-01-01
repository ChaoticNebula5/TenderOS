import type {
  ComplianceLastDecision,
  ComplianceLoweredBecause,
  ComplianceResponse,
} from "../api/client";
import { listed } from "../bid/wordParts";
import { formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { countWord } from "../home/homeWords";

// The five answers in words, whose each is, and why TenderOS gave it. Every
// other file of words on the Compliance page is made of these.

// ------------------------------------------------------------ the answers

// As a sentence says one: "You said met on 19 Dec."
const SAID: Readonly<Record<string, string>> = {
  fully_compliant: "met",
  partially_compliant: "partly met",
  non_compliant: "not met",
  evidence_unavailable: "no proof",
  clarification_required: "to ask the client",
};

// An answer this page has no word for is one the api got since: said as it is,
// and never left out.
export const saidWords = (status: string): string => SAID[status] ?? status.replaceAll("_", " ");

export const isCompliant = (status: string) =>
  status === "fully_compliant" || status === "partially_compliant";

// ------------------------------------------------------------ TenderOS's reason

// In place of its stored sentence, which is for the answer it first had and
// still says that it is met. Each is true for one proof and for several.
const LOWERED: Readonly<Record<ComplianceLoweredBecause, string>> = {
  none_cited: "TenderOS could not name any proof for this.",
  expired: "What TenderOS found as proof has run out.",
  unverified: "What TenderOS found as proof has not been verified yet.",
  withdrawn: "What TenderOS found as proof has been archived.",
  none_valid: "None of the proof TenderOS found for this counts.",
  only_part_valid: "Only part of the proof TenderOS found for this counts.",
};

const written = (words: string | null): string | null => words?.trim() || null;

// Why TenderOS's own latest answer is what it is.
export const tenderosReason = (entry: ComplianceResponse): string | null =>
  entry.automated_lowered_because === null
    ? written(entry.automated_reasoning_summary)
    : LOWERED[entry.automated_lowered_because];

// Why the answer in effect is what it is: TenderOS's reason, or the person's own
// words.
export const answerReason = (entry: ComplianceResponse): string | null =>
  entry.decided_by === "analysis" ? tenderosReason(entry) : written(entry.reasoning_summary);

// TenderOS has answered the words there are now. The field is optional in the
// client only.
export const isForNowWords = (entry: ComplianceResponse) =>
  entry.analysis_for_current_wording !== false;

// ------------------------------------------------------------ who, and when

export interface Reader {
  myId: string | null;
  view?: DateView;
}

export const isMine = (decision: ComplianceLastDecision | null, { myId }: Reader) =>
  decision !== null && myId !== null && decision.user_id === myId;

// "You", "Vikram Menon", and "Somebody" for a person who has no account any more.
export const whoOf = (decision: ComplianceLastDecision | null, reader: Reader): string =>
  isMine(decision, reader) ? "You" : (decision?.display_name ?? "Somebody");

// "You said met on 19 Dec": the person's answer that is in effect.
export function theySaid(entry: ComplianceResponse, reader: Reader): string {
  const { last_decision: last } = entry;
  const when = last === null ? "" : ` ${formatWhen(last.at, "day", reader.view)}`;
  return `${whoOf(last, reader)} said ${saidWords(entry.status)}${when}`;
}

// Before "reason": "Your", "Vikram Menon's", and "Their" for a person who has no
// account any more.
export function whose(decision: ComplianceLastDecision | null, reader: Reader): string {
  const who = whoOf(decision, reader);
  return who === "You" ? "Your" : who === "Somebody" ? "Their" : `${who}'s`;
}

// "confirmed by you", "changed by Vikram Menon". Taking TenderOS's answer is a
// yes to it.
export function decidedBy(decision: ComplianceLastDecision, reader: Reader): string {
  const did = decision.what === "changed" ? "changed" : "confirmed";
  const who = whoOf(decision, reader);
  return `${did} by ${who === "You" ? "you" : who === "Somebody" ? "somebody" : who}`;
}

// ------------------------------------------------------------ several of them

const MOST_NAMED = 3;

// Codes and papers by name: "ELIG-002", "ELIG-002 and EXP-001", "A, B, C and four
// more".
export const named = (names: readonly string[]): string =>
  listed(
    names.length <= MOST_NAMED
      ? names
      : [...names.slice(0, MOST_NAMED), `${countWord(names.length - MOST_NAMED)} more`],
  );

export const itOrThem = (count: number) => (count === 1 ? "it" : "them");
