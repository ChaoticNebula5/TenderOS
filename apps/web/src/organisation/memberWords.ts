import type { MemberResponse, MeResponse } from "../api/client";
import type { WhoAndWhere } from "../auth/readAgain";
import { aRole } from "./roleFacts";
import { memberWithEmail } from "./settleMemberChange";
import type { Ending, MemberChange, RowChange } from "./settleMemberChange";

// Every sentence the Organisation page says about a change, in one place. The
// api's own messages are never shown: they are for any client, and these name
// the people and the organisation.

// What a person reads when the same try may work a moment later.
const WAIT = "Too many tries. Wait a minute, then try again.";
const UNKNOWN = "TenderOS could not be reached, so it is not known whether this was saved.";

// Emails are matched letter by letter up to the @, so an address typed with
// other capitals finds no account. The last sentence goes when the api matches
// them without regard to capitals, at sign-up, sign-in and adding
// (KNOWN_LIMITATIONS.md, "Capital letters in an email").
const NO_ACCOUNT =
  "No TenderOS account uses this email. Ask them to sign up first. " +
  "If they have, check the spelling and the capital letters.";

export const ONLY_ADMIN =
  "You are the only admin, so you cannot leave or change your role. " +
  "Make someone else an admin first.";

const organizationOf = (now: WhoAndWhere) =>
  now.meResponse.memberships.find((m) => m.organization_id === now.organizationId);

// "You are now in Asha Rao's organisation."
function whereNow(now: WhoAndWhere | null): string {
  if (now === null) return "";
  const here = organizationOf(now);
  return here ? ` You are now in ${here.organization_name}.` : " You are in no organisation now.";
}

// Once the person is not the admin they were: said at the top of the page they
// are then on. Null when they still are.
export function aboutYou(
  change: MemberChange,
  ending: Ending,
  now: WhoAndWhere | null,
  { me, organizationId, organizationName }: Place,
): string | null {
  const still = now?.meResponse.memberships.some((m) => m.organization_id === organizationId);
  if (ending === "not-admin") {
    if (still === false) {
      return `You are no longer in ${organizationName}. Nothing was changed.${whereNow(now)}`;
    }
    return "You are no longer an admin here. Nothing was changed.";
  }
  const mine = change.kind !== "add" && change.member.user_id === me.user.id;
  if (!mine || ending !== "done") return null;
  if (change.kind === "remove") return `You left ${organizationName}.${whereNow(now)}`;
  return `You are now ${aRole(change.role)} here.`;
}

export interface Place {
  me: MeResponse;
  organizationId: string;
  organizationName: string;
}

export function done(change: RowChange): string {
  const name = change.member.display_name;
  return change.kind === "role" ? `${name} is now ${aRole(change.role)}.` : `${name} was removed.`;
}

// Why a role was not changed, or a member not removed.
export function notDone(change: RowChange, ending: Ending): string {
  const name = change.member.display_name;
  if (ending === "gone") return `${name} was already removed.`;
  if (ending === "last-admin") return "Nothing was changed, because you are now the only admin.";
  if (ending === "wait") return WAIT;
  if (ending === "no-answer") {
    const still = change.kind === "role" ? "their old role" : "them";
    return `No answer came, and the list still shows ${still}. Try again.`;
  }
  return `${UNKNOWN} Try again.`;
}

// TenderOS sends no email, so the person who added them has to say.
export function added(member: MemberResponse | undefined, role: string): string {
  const who = member?.display_name ?? "They";
  const is = member ? "is" : "are";
  return (
    `${who} ${is} now here as ${aRole(member?.role ?? role)}. TenderOS does not email them, ` +
    "so tell them. They pick this organisation in their account menu."
  );
}

// Why someone was not added. field: what to put right is the email.
export function notAdded(
  ending: Ending,
  email: string,
  members: readonly MemberResponse[] | null,
  me: MeResponse,
): { field: boolean; words: string } {
  if (ending === "bad-email") {
    return { field: true, words: "Enter the whole address, such as name@company.in." };
  }
  if (ending === "no-account") return { field: true, words: NO_ACCOUNT };
  if (ending === "already-here") {
    const found = memberWithEmail(members, email);
    if (found?.user_id === me.user.id) {
      return { field: true, words: "That is your own email. You are already here." };
    }
    return {
      field: true,
      words: found
        ? `${found.display_name} is already here, as ${aRole(found.role)}.`
        : "They are already here.",
    };
  }
  if (ending === "wait") return { field: false, words: WAIT };
  if (ending === "no-answer") {
    return { field: false, words: "No answer came, and they are not in the list. Try again." };
  }
  return { field: false, words: `${UNKNOWN} Try again.` };
}
