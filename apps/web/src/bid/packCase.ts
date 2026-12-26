import type { SubmissionPackResponse } from "../api/client";

// What a signed-off bid's pack is, in one word, from the api's answer
// (GET /tenders/{id}/submission-pack). It decides the case and nothing else;
// packWords.ts says it.
//
// The api says two things about a pack, and they are about different moments.
// `state` is the pack against the sign-off as it was when the pack was BUILT.
// `up_to_date` is the pack against the bid NOW: the same content, and the same
// sign-off. So a pack can be out of date although nothing on the bid changed,
// because it was made before the sign-off, or for an earlier one. The page
// says "the bid changed" only when the sign-off is the same and the content
// must be what differs.

export type OldWhy =
  | "bid_changed"
  | "before_sign_off"
  | "earlier_sign_off"
  // The reviews could not be read, so the sign-off cannot be compared.
  | "unknown";

export type PackCase =
  // Not answered yet: the page shows its loading lines.
  | { kind: "waiting" }
  // The first read failed.
  | { kind: "unread" }
  | { kind: "none" }
  // `compared` is false when TenderOS has nothing to compare it with.
  | { kind: "ready"; compared: boolean }
  | { kind: "old"; why: OldWhy }
  // Up to date with the bid, which changed after the sign-off.
  | { kind: "changed"; parts: readonly string[] };

export interface PackRead {
  // Undefined until the first answer; null when the bid has no pack.
  pack: SubmissionPackResponse | null | undefined;
  failed: boolean;
}

// `signOff`: the approved sign-off's review. Undefined until the reviews are
// read, null when they could not be.
export function packCase({ pack, failed }: PackRead, signOff: string | null | undefined): PackCase {
  if (pack === undefined) return failed ? { kind: "unread" } : { kind: "waiting" };
  if (pack === null) return { kind: "none" };
  if (pack.state === "not_signed_off") return { kind: "old", why: "before_sign_off" };
  if (!pack.up_to_date) {
    if (signOff === undefined) return { kind: "waiting" };
    if (signOff === null) return { kind: "old", why: "unknown" };
    const same = pack.sign_off?.gate_id === signOff;
    return { kind: "old", why: same ? "bid_changed" : "earlier_sign_off" };
  }
  if (pack.state === "changed_since_sign_off")
    return { kind: "changed", parts: pack.changed_files };
  return { kind: "ready", compared: pack.state === "signed_off" };
}

// The parts of a pack that the api compares with what was signed off
// (submission_pack/basis.py, PARTS), in its order: in a sentence, and as a row
// of the panel. packCase.test.ts reads the api's list.
export const PACK_PARTS: readonly { path: string; the: string; row: string }[] = [
  { path: "proposal.docx", the: "the proposal", row: "Proposal" },
  {
    path: "compliance-statement.xlsx",
    the: "the compliance statement",
    row: "Compliance statement",
  },
  { path: "team.xlsx", the: "the team", row: "Team" },
  { path: "evidence-index.xlsx", the: "the evidence list", row: "Evidence" },
  { path: "submission-documents.xlsx", the: "the submission forms", row: "Submission forms" },
  { path: "pricing/", the: "the pricing", row: "Pricing" },
];

// The pack's one file that is for the team and not for the buyer: it lists
// what is still open on the bid (submission_pack/names.py, ABOUT).
export const INTERNAL_FILE = "internal-about-this-pack.txt";

// The parts this pack has: every one but the pricing, which is there when the
// bid has a pricing workbook, or had one when it was signed off.
export function partsOf(pack: SubmissionPackResponse) {
  return PACK_PARTS.filter(
    ({ path }) =>
      path !== "pricing/" ||
      pack.changed_files.includes(path) ||
      pack.entries.some((one) => one.path.startsWith(path)),
  );
}
