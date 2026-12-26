import type { BidHistoryEntry } from "../api/client";
import { REVIEW_PLACE } from "../home/homeWords";
import { runNow } from "./closeBid";
import { beforeDeadline, markedWhen, markingOf, reopenedSince } from "./markedBy";
import type { ClosedStatus, Marking } from "./markedBy";
import { unreadWords } from "./packWords";
import type { PackFacts } from "./packWords";
import { STEP_PATH, checkedOnce, doneSteps } from "./trail";
import type { StepKey, TrailFacts } from "./trail";
import { act, link, listed, textAct, theirs } from "./wordParts";
import type { BidButton, LargeLine } from "./wordParts";

// A bid that is submitted, won, lost or withdrawn: how it ended, who said so
// and when, what is still here, and the way back.
//
// Who and when come from the bid's history (markedBy.ts). When it does not
// have them, the sentence says less. What stays here names only what this bid
// has, and the buttons go with the same facts. A win is the one line on this
// page in the band that asks nothing of anybody (DESIGN.md, What matters looks
// it, rule 4), and everybody sees it.

export interface HistoryFacts {
  // Not read yet, so a closed bid shows its loading lines.
  waiting: boolean;
  // Newest first. Null when they could not be read, or are from before the
  // bid was last changed.
  entries: readonly BidHistoryEntry[] | null;
}

export interface ClosedWords {
  waiting: boolean;
  line: LargeLine;
  sentence: string[];
  buttons: BidButton[];
  // The pack could not be read.
  unread: string | null;
  // A run that is still going on this closed bid: news, and it costs money.
  still: string | null;
  cancel: { started: string | null } | null;
}

export interface ClosedFacts extends Omit<TrailFacts, "sending" | "signers"> {
  name: string | null;
  pack: PackFacts;
  history: HistoryFacts;
}

const DID: Readonly<Record<ClosedStatus, { did: string; was: string; bare: string }>> = {
  submitted: {
    did: "marked it submitted",
    was: "It was marked submitted",
    bare: "This bid was submitted.",
  },
  won: { did: "marked it won", was: "It was marked won", bare: "This bid was won." },
  lost: { did: "marked it lost", was: "It was marked lost", bare: "This bid was lost." },
  // The large line says it already.
  withdrawn: { did: "withdrew it", was: "It was withdrawn", bare: "" },
};

const REOPEN = "Marked by mistake? Reopen it";
const CHANGE = "Marked by mistake? Change it";
export const OPEN_AGAIN = "Open the bid again";

export function closedWords(status: ClosedStatus, facts: ClosedFacts): ClosedWords {
  const { bid, actions, name, myId, gates, history, pack, view = {} } = facts;
  const entries = history.entries ?? [];
  const marking = markingOf(entries, status, myId);
  const mayEdit = actions.has("create_bid");
  const due = bid.submission_due_at;

  // What the bid has. A draft exists once the run reached its final check; in
  // a sign-off redo the phase goes back with the step, so the reviews say it.
  const done = doneSteps(facts);
  const checked = done.has("compliance") || checkedOnce(bid, gates);
  const drafted =
    done.has("proposal") ||
    bid.phase.number === 3 ||
    (gates ?? []).some(
      (gate) => gate.gate_type === "finding_resolution" || gate.gate_type === "final_readiness",
    );
  const hasPack = pack.pack != null && actions.has("view_submission_pack");

  const to = (step: StepKey) => `/tenders/${bid.id}/${STEP_PATH[step]}`;
  const proposal = drafted ? [link("Read the proposal", to("proposal"))] : [];
  const answers = checked ? [link("See the answers", to("compliance"))] : [];
  const mine = (...buttons: BidButton[]) => (mayEdit ? buttons : []);

  const run = runNow(bid);
  const base = {
    waiting: history.waiting,
    unread: null,
    still:
      run.kind === "none"
        ? null
        : run.kind === "working"
          ? "Its run is still going."
          : `Its run is still open: it waits at ${REVIEW_PLACE[run.gateType]}.`,
    cancel: run.kind !== "none" && actions.has("cancel_workflow_run") ? { started: null } : null,
  };

  switch (status) {
    case "submitted":
      return {
        ...base,
        line: theirs(name === null ? "This bid is in." : `This bid is in, ${name}.`),
        sentence: sentences(
          who(marking, beforeDeadlineOf(marking, "the")),
          mayEdit && "When the buyer decides, say how it went.",
        ),
        buttons: mine(
          act("We won", "mark_won"),
          act("We lost", "mark_lost"),
          textAct(REOPEN, "reopen"),
        ),
      };

    case "won":
      return {
        ...base,
        line: { before: "Your team ", marked: "won this one", after: "." },
        sentence: sentences(
          who(marking),
          sentIn(),
          stays([drafted && "its proposal", hasPack && "its pack"], "here"),
        ),
        buttons: [
          ...proposal,
          ...(hasPack ? [act("Download the pack", "download_pack")] : []),
          ...mine(textAct(CHANGE, "change_status")),
        ],
        unread: actions.has("view_submission_pack") ? unreadWords(pack) : null,
      };

    case "lost":
      return {
        ...base,
        line: theirs(name === null ? "Not this time." : `Not this time, ${name}.`),
        sentence: sentences(
          who(marking),
          stays(
            [checked && "its answers", done.has("team") && "its team", drafted && "its proposal"],
            "here, for when a tender like it comes up",
          ),
        ),
        buttons: [...proposal, ...answers, ...mine(textAct(CHANGE, "change_status"))],
      };

    case "withdrawn": {
      // What the last run left decides what opening it again means. A run that
      // is signed off, or still going, needs no new one.
      const needsRun =
        bid.run !== null && run.kind === "none" && bid.outcome?.kind !== "signed_off";
      return {
        ...base,
        line: theirs(
          marking?.by !== "you"
            ? "This bid was withdrawn."
            : name === null
              ? "You stepped back from this one."
              : `You stepped back from this one, ${name}.`,
        ),
        sentence: sentences(
          who(marking, beforeDeadlineOf(marking, "its")),
          "Everything on it is still here.",
          mayEdit &&
            (needsRun
              ? "You can open it again, and it then needs a new run."
              : "You can open it again."),
        ),
        buttons: [...mine(act(OPEN_AGAIN, "reopen")), ...answers],
      };
    }
  }

  function beforeDeadlineOf(one: Marking | null, whose: "the" | "its"): string {
    return one === null ? "" : beforeDeadline(one, due, bid.due_time_set, whose);
  }

  // "You marked it won on 2 Feb 2027 at 10:14."
  function who(one: Marking | null, then = ""): string {
    const { did, was, bare } = DID[status];
    if (one === null) return bare;
    const when = `${markedWhen(one, view)}${then}`;
    if (one.by === null) return `${was}${when}.`;
    return `${one.by === "you" ? "You" : one.by.name} ${did}${when}.`;
  }

  // A won bid's own marking as submitted, when its day is known and nothing
  // opened the bid again after it. The day alone: that is all it is for.
  function sentIn(): string {
    const sent = markingOf(entries, "submitted", myId);
    if (sent === null || sent.day === null || reopenedSince(entries, "submitted")) return "";
    const when = markedWhen({ ...sent, at: null }, view);
    return `${DID.submitted.was}${when}${beforeDeadlineOf(sent, "the")}.`;
  }
}

const sentences = (...all: (string | false)[]): string[] => [
  all.filter((one) => one !== false && one !== "").join(" "),
];

// "Its answers, its team and its proposal stay here."
function stays(has: readonly (string | false)[], where: string): string {
  const there = has.filter((one) => one !== false);
  if (there.length === 0) return "Everything on it is still here.";
  const one = there.length === 1 && there[0] !== "its answers";
  const words = `${listed(there)} ${one ? "stays" : "stay"} ${where}.`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
