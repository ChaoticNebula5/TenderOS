import { formatErrorDetail } from "../api/formatErrorDetail";
import { formatDueInFull } from "../format/date";
import { formatInr } from "../format/inr";
import { countWord } from "../home/homeWords";
import type { Change, Conflict, DetailKey, Warning } from "./bidChanges";
import type { SaveTrouble } from "./saveDetails";

// Every sentence of Edit details (routes/BidEdit.tsx), apart from the fields'
// own, which New bid has too (bidform/fieldWords.ts). bidChanges.ts decides
// what changed and what that does; this says it. editWords.test.ts holds each
// one.

export const EDIT_TITLE = "Edit details";
export const SAVE = "Save the change";
export const SAVE_MANY = "Save the changes";
export const SAVING = "Saving...";
export const LEAVE_IT = "Leave it as it was";
export const NOTHING_CHANGED = "Nothing is changed yet";
export const SAVED = "Saved.";

// ------------------------------------------------------------ what is changing

export function changingTitle(count: number): string {
  if (count === 0) return NOTHING_CHANGED;
  return `You are changing ${countWord(count)} ${count === 1 ? "thing" : "things"}`;
}

export const DETAIL_LABEL: Readonly<Record<DetailKey, string>> = {
  name: "Bid name",
  client: "Client",
  number: "Tender number",
  due: "Deadline",
  value: "Estimated value",
};

const NONE = "None";

// "8 Jan 2027, 15:00 IST", or "8 Jan 2027, time not set": always the year and
// always "IST", as this is checked against the tender notice.
function dueText(sent: string): string {
  const timeSet = sent.length > 10;
  const at = timeSet ? sent : `${sent}T23:59:59+05:30`;
  // formatDueInFull starts with the weekday: "Friday, 8 Jan 2027, 15:00 IST".
  const full = formatDueInFull(at, timeSet);
  return full.slice(full.indexOf(", ") + 2);
}

export function detailText(key: DetailKey, sent: string | null): string {
  if (sent === null) return NONE;
  if (key === "due") return dueText(sent);
  if (key === "value") return formatInr(sent, "figures");
  return sent;
}

const DAY_MS = 24 * 60 * 60 * 1000;
// Whole days between two India days, each the first ten characters of a due.
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / DAY_MS);

// Under a changed deadline: "Seven days more." Null for any other detail, and
// when there was no deadline before or is none now.
export function changeNote({ key, was, now }: Change): string | null {
  if (key !== "due" || was === null || now === null) return null;
  const days = daysBetween(was, now);
  if (days === 0) {
    if (now.length === 10) return "The same day, with no time.";
    return was.length === 10 ? "The same day, with a time." : "The same day, at a new time.";
  }
  const count = countWord(Math.abs(days));
  const words = `${count} ${Math.abs(days) === 1 ? "day" : "days"} ${days > 0 ? "more" : "less"}.`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ------------------------------------------------------------ what it does to the bid

export interface WarningWords {
  title: string;
  words: string;
}

// No link before saving: leaving the form loses what was typed, and a check
// run before the save would not count it. The Bid page has the link, after.
const THEN_RUN_IT = "Once this is saved, run it again on the final check's page.";

const PART: Readonly<Record<"name" | "number" | "both", { old: string; next: string }>> = {
  name: { old: "name", next: "one" },
  number: { old: "number", next: "one" },
  both: { old: "name and number", next: "ones" },
};

export function warningWords(warning: Warning): WarningWords {
  switch (warning.kind) {
    case "check_again": {
      const { signOffWith: who, because } = warning;
      // "you" alone takes "have", as two people do.
      const have = who === "you" || who?.includes(" and ") ? "have" : "has";
      const blocks =
        who === null
          ? "it blocks the sign-off."
          : `it blocks the sign-off that ${who} ${have} open.`;
      const words =
        because === "name"
          ? `It looked at this bid under its old name. Until it has looked again, ${blocks}`
          : because === "due"
            ? `It looked at this bid, and at every certificate in it, before this change. Until it has looked again with the new date, ${blocks}`
            : `It looked at this bid, and at every certificate in it, before this change. Until it has looked again, ${blocks} With no deadline it cannot tell whether a certificate runs out in time.`;
      return { title: "The final check has to run again", words: `${words} ${THEN_RUN_IT}` };
    }
    case "check_running":
      return {
        title: "The final check may have to run again",
        words:
          "It is starting or running now, and may not count this change. If it does not, it blocks the sign-off until it has run again.",
      };
    case "pack_differs": {
      const { old, next } = PART[warning.what];
      return {
        title: "The pack will differ from what was signed off",
        words: `The signed-off proposal has the old ${old}. A pack made from now on has the new ${next}.`,
      };
    }
  }
}

// ------------------------------------------------------------ after saving, on the Bid page

export const OPEN_FINAL_CHECK = "Open the final check";

// What the Bid page says once as it opens. `notice`: it stays on the page too,
// with the link to the final check.
export function savedWords(warning: Warning | null): { say: string; notice: boolean } {
  switch (warning?.kind) {
    case "check_again":
      return {
        say: `${SAVED} The final check has to run again before the sign-off.`,
        notice: true,
      };
    case "check_running":
      return {
        say: `${SAVED} The final check was running, so it may have to run again before the sign-off.`,
        notice: true,
      };
    default:
      return { say: SAVED, notice: false };
  }
}

// ------------------------------------------------------------ somebody else, meanwhile

const DETAIL_NAME: Readonly<Record<DetailKey, string>> = {
  name: "The bid's name",
  client: "The client",
  number: "The tender number",
  due: "The deadline",
  value: "The estimated value",
};

// "The deadline was changed to 12 Jan 2027, 15:00 IST while you were here.
// Nothing is saved yet. Save again to make it 15 Jan 2027, 15:00 IST."
// `movedOn`: the save would also do something the form did not say, and its
// warning is shown under these words.
export function conflictWords(conflicts: readonly Conflict[], movedOn = false): string {
  const moved = conflicts.map(({ key, theirs }) =>
    theirs === null
      ? `${DETAIL_NAME[key]} was taken off while you were here.`
      : `${DETAIL_NAME[key]} was changed to ${detailText(key, theirs)} while you were here.`,
  );
  const [only] = conflicts;
  const again =
    conflicts.length > 1
      ? "Save again to put yours in their place."
      : only.mine === null
        ? "Save again to take it off."
        : `Save again to make it ${detailText(only.key, only.mine)}.`;
  const too = movedOn ? " The bid has moved on too." : "";
  return `${moved.join(" ")}${too} Nothing is saved yet. ${again}`;
}

// The save stopped only for a warning that was not on the form.
export const MOVED_ON = "The bid moved on while you were here. Nothing is saved yet.";

// The button that takes theirs. A day or an amount is said; a name can be 300
// characters long, so it is not.
export function keepTheirs({ key, theirs }: Conflict): string {
  if (theirs === null) {
    return key === "due" ? "Keep it with no deadline" : `Keep the ${KEEP_NAME[key]} empty`;
  }
  if (key === "due") return `Keep ${dueText(theirs).split(",")[0]}`;
  if (key === "value") return `Keep ${detailText(key, theirs)}`;
  return `Keep the changed ${KEEP_NAME[key]}`;
}

const KEEP_NAME: Readonly<Record<DetailKey, string>> = {
  name: "name",
  client: "client",
  number: "tender number",
  due: "deadline",
  value: "value",
};

// ------------------------------------------------------------ saving failed

export const NOT_KNOWN =
  "TenderOS did not answer, so it is not known whether this was saved. Try again: saving the same details twice changes nothing.";

// "Try again in 40 seconds.", or "in a minute" when the api did not say.
export function tryAgainIn(seconds: number | null): string {
  if (seconds === null) return "Try again in a minute.";
  return `Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

export function saveFailed(trouble: SaveTrouble): string {
  switch (trouble.at) {
    case "gone":
      return "This bid is not here any more, so nothing was saved.";
    case "unknown":
      return NOT_KNOWN;
    case "read":
      return trouble.status === 429
        ? `TenderOS is busy, so nothing was saved. ${tryAgainIn(trouble.retryAfter)}`
        : "TenderOS could not check the bid first, so nothing was saved. Try again.";
    case "save":
      if (trouble.status === 403) {
        return "Your role here can no longer edit a bid, so nothing was saved. Ask an admin of your organisation.";
      }
      if (trouble.status === 422) {
        const said = formatErrorDetail(trouble.error).replace(/\.$/, "");
        return `TenderOS did not take these details, so nothing was saved. It said: ${said}.`;
      }
      if (trouble.status === 429) {
        return `TenderOS is busy, so nothing was saved. ${tryAgainIn(trouble.retryAfter)}`;
      }
      return `TenderOS had a problem saving this (${trouble.status}). Try again.`;
  }
}

// ------------------------------------------------------------ a role that cannot

// `who`: "A bid manager or an admin" from the role table, or null while that
// is not to hand.
export function cannotEdit(organisation: string | null, who: string | null): string {
  const first = `Your role in ${organisation ?? "this organisation"} cannot edit a bid.`;
  return who === null ? first : `${first} Only ${who.charAt(0).toLowerCase()}${who.slice(1)} can.`;
}
