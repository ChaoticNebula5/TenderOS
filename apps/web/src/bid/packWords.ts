import type { BidListItemResponse, GateResponse, SubmissionPackResponse } from "../api/client";
import { formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import type { Actions } from "../home/bidState";
import { capital, countWord } from "../home/homeWords";
import { tryAgainIn } from "./editWords";
import { INTERNAL_FILE, PACK_PARTS, packCase, partsOf } from "./packCase";
import type { OldWhy, PackCase, PackRead } from "./packCase";
import { latest } from "./trail";
import { act, dueBefore, listed, mine, recordTime, textAct } from "./wordParts";
import type { BidButton, LargeLine, Rich } from "./wordParts";

// A signed-off bid that this person sends in: what is said about its pack, and
// which buttons go with it. packCase.ts decides the case.
//
// TenderOS does not submit bids, so the sentence says what is left to do by
// hand. One file of the pack must not be sent, and it is in the sentence
// itself: a person who uploads the whole pack would send the buyer a list of
// their own open points.

export interface PackFacts extends PackRead {
  // A build is going: this person's, or one that was going on opening.
  making: boolean;
}

export interface PackWords {
  // The pack has not been read yet, so nothing here is to be shown.
  waiting: boolean;
  line: LargeLine;
  sentence: Rich;
  buttons: BidButton[];
  under: string | null;
  // The pack could not be read, or not again: said beside "Check again".
  unread: string | null;
  // The parts against what was signed off, in place of the sign-off's record.
  against: boolean;
}

interface Facts {
  bid: BidListItemResponse;
  name: string | null;
  actions: Actions;
  // Null when not read yet, and when the read failed.
  gates: readonly GateResponse[] | null;
  gatesFailed: boolean;
  pack: PackFacts;
  view?: DateView;
}

const SEND_IN = "Now send it in";
const AGAIN = "Make the pack again";
const NOT_SUBMITS = "TenderOS does not submit bids.";
const MARK_IT = "mark it here so your team knows it went.";

export const MAKE = "Make the pack";
export const MAKE_AGAIN = "Make it again";
export const MAKING = "Making the pack";
export const DOWNLOADING = "Getting the pack";
export const PACK_READY = "The pack is ready.";
export const NOT_MADE = "The pack was not made.";
export const NOT_READ = "The pack could not be read just now.";
export const NOT_READ_AGAIN = "The pack may have changed. It could not be read again just now.";

// That the pack could not be read, or not again; null when it could.
export const unreadWords = ({ pack, failed }: PackRead): string | null =>
  !failed ? null : pack == null ? NOT_READ : NOT_READ_AGAIN;

// The sign-off that counts now. Null when it is not among the reviews read.
function signOffOf(gates: readonly GateResponse[] | null): GateResponse | null {
  const gate = latest(gates ?? [], "final_readiness");
  return gate?.status === "approved" ? gate : null;
}

function caseOf({ pack, gates, gatesFailed }: Facts): PackCase {
  const signOff =
    gates === null ? (gatesFailed ? null : undefined) : (signOffOf(gates)?.gate_id ?? null);
  return packCase(pack, signOff);
}

export function packWords(facts: Facts): PackWords {
  const { bid, name, actions, gates, pack, view = {} } = facts;
  const which = caseOf(facts);
  const held = pack.pack ?? null;
  const before = dueBefore(bid, view.now ?? new Date());
  const at = (value: string | null | undefined) => formatWhen(value, "at", view);

  const signedOff = (marked: string): LargeLine => ({
    before: name === null ? "It is signed off. " : `It is signed off, ${name}. `,
    marked,
    after: ".",
  });
  const byDeadline: Rich = before === null ? [] : [" before ", { b: before }];
  const youHave: Rich =
    before === null ? [] : [" You have until ", { b: before }, " to send it in."];
  const allBut: Rich = [", all but ", { b: INTERNAL_FILE }, ", which is for your team."];
  const upload: Rich = [
    `${NOT_SUBMITS} Upload the pack's files on the buyer's portal`,
    ...byDeadline,
    ...allBut,
    ` Then ${MARK_IT}`,
  ];

  const mark = actions.has("create_bid") ? [act("Mark as submitted", "mark_submitted")] : [];
  const make = (words: string) =>
    actions.has("build_submission_pack") ? [act(words, "make_pack", true)] : [];
  const download = act("Download the pack", "download_pack", true);

  const maker = held?.built_by_name ?? null;
  const madeAt = at(held?.built_at);
  const madeIt = maker === null ? `It was made ${madeAt}.` : `${maker} made it ${madeAt}.`;

  const said = words();
  if (!pack.making) return said;
  // The line and the sentence stay as they were before the press.
  return {
    ...said,
    buttons: [...make(which.kind === "old" ? MAKE_AGAIN : MAKE), ...mark],
    under: "You can leave this page. The pack will be here when you come back.",
  };

  function words(): PackWords {
    const base = {
      waiting: false,
      under: null,
      unread: unreadWords(pack),
      against: false,
    };
    switch (which.kind) {
      case "waiting":
      case "none":
        return {
          ...base,
          waiting: which.kind === "waiting",
          line: signedOff(SEND_IN),
          sentence: [
            `${NOT_SUBMITS} Make the pack, upload its files on the buyer's portal`,
            ...byDeadline,
            `, then ${MARK_IT}`,
          ],
          buttons: [...make(MAKE), ...mark],
          under:
            "One zip: the proposal, the compliance statement, and any résumés, pricing and forms the bid has.",
        };

      case "unread":
        return { ...base, line: signedOff(SEND_IN), sentence: upload, buttons: mark };

      case "ready":
        return {
          ...base,
          line: signedOff(SEND_IN),
          sentence: which.compared
            ? upload
            : [
                ...upload,
                " TenderOS cannot compare this pack with what was signed off, so read it through first.",
              ],
          buttons: [download, ...mark],
          under: `${PACK_READY} ${madeIt}`,
        };

      case "old":
        return {
          ...base,
          line: signedOff(AGAIN),
          sentence: [oldWords(which.why), ...youHave],
          buttons: [...make(MAKE_AGAIN), ...mark, textAct("Download the old one", "download_pack")],
        };

      case "changed":
        return {
          ...base,
          ...changedWords(which.parts),
          buttons: [download, ...mark],
          under: madeIt,
          against: true,
        };
    }
  }

  function oldWords(why: OldWhy): string {
    switch (why) {
      case "bid_changed": {
        const who = maker === null ? "the pack was made" : `${maker} made the pack`;
        const signer = held?.sign_off?.decided_by_name ?? null;
        const signed = signer === null ? "was signed off" : `${signer} signed off`;
        return `The bid changed after ${who} ${madeAt}, so that one is out of date. TenderOS compares the new one with what ${signed}.`;
      }
      case "before_sign_off":
        return "The pack was made before the sign-off, so it says it is not signed off. Make it again to send the signed-off one.";
      case "earlier_sign_off": {
        const gate = signOffOf(gates);
        const signer = gate?.decided_by_name ?? null;
        const when = gate?.decided_at == null ? "" : ` ${at(gate.decided_at)}`;
        const one = signer === null ? "that counts now" : `${signer} gave${when}`;
        return `The pack was made for an earlier sign-off. Make it again for the one ${one}.`;
      }
      case "unknown":
        return "The pack is out of date.";
    }
  }

  function changedWords(parts: readonly string[]): { line: LargeLine; sentence: Rich } {
    const names = parts.map(
      (path) => PACK_PARTS.find((one) => one.path === path)?.the ?? "another part",
    );
    const all = held !== null && parts.length >= partsOf(held).length;
    const one = parts.length === 1;
    const what = all ? "the whole pack" : one ? names[0] : `these ${countWord(parts.length)}`;
    const signer = held?.sign_off?.decided_by_name ?? null;
    const signed = signer === null ? "the bid was signed off" : `${signer} signed the bid off`;
    const when = held?.sign_off?.decided_at;
    const after = when == null ? signed : `${signed} ${at(when)}`;
    const now = all
      ? "It has them as they are now. Read it again"
      : one
        ? "The pack has it as it is now. Read it again"
        : "The pack has them as they are now. Read them again";
    return {
      line: mine(name, "", `read ${what} again`, " before you send it in."),
      sentence: [
        `${all ? "Every part of the pack" : capital(listed(names))} changed after ${after}. ${now}, or ask for a second look. Then upload the pack's files`,
        ...byDeadline,
        ...allBut,
      ],
    };
  }
}

// ------------------------------------------------------------ the panel

export const AGAINST_TITLE = "Against what was signed off";

export interface AgainstRow {
  label: string;
  changed: boolean;
  value: string;
}

// Each part of the pack against the sign-off, for a pack that differs.
export function againstWords(pack: SubmissionPackResponse): {
  rows: AgainstRow[];
  note: string | null;
} {
  const rows = partsOf(pack).map(({ path, row }) => {
    const changed = pack.changed_files.includes(path);
    return { label: row, changed, value: changed ? "Changed since" : "As signed" };
  });
  const by = pack.sign_off?.decided_by_name ?? null;
  const when = recordTime(pack.sign_off?.decided_at);
  const said = [by === null ? null : `by ${by}`, when].filter((part) => part !== null).join(", ");
  return { rows, note: said === "" ? null : `Signed off ${said}.` };
}

// ------------------------------------------------------------ what a press says

// Why "Make the pack" did not start a build. A build that was going already
// is not a failure: the api answers with that one.
export function notStarted(status: number | null, retryAfter: number | null): string {
  if (status === null) {
    return "TenderOS did not answer, so it is not known whether the pack is being made. Trying again is safe.";
  }
  if (status === 403) return `${NOT_MADE} Your role here can no longer make it.`;
  if (status === 429) return `${NOT_MADE} TenderOS is busy. ${tryAgainIn(retryAfter)}`;
  return `${NOT_MADE} TenderOS had a problem (${status}). Try again.`;
}

export function notDownloaded(status: number | null, retryAfter: number | null): string {
  if (status === null) return "TenderOS did not answer, so the pack was not downloaded. Try again.";
  if (status === 403) return "Your role here can no longer download the pack.";
  if (status === 404) {
    return "TenderOS could not find the pack's file. Make the pack again on the sign-off page.";
  }
  if (status === 429) {
    return `TenderOS is busy, so the pack was not downloaded. ${tryAgainIn(retryAfter)}`;
  }
  return `TenderOS had a problem getting the pack (${status}). Try again.`;
}
