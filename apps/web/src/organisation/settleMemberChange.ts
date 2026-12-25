import { ApiError, addMember, changeMemberRole, removeMember } from "../api/client";
import type { MemberResponse } from "../api/client";
import { readEnvelopeCode } from "../api/formatErrorDetail";
import type { ReadAgain, WhoAndWhere } from "../auth/readAgain";

// Sends one change to who is in the organisation and finds out how it ended. No
// React here: the Organisation page calls this and says what it found
// (memberWords.ts).
//
// The list is read again after every change, refused or not, because another
// admin may be at work too. When no answer came, the list is also what says
// whether the change was made.

// A change to somebody who is in it.
export type RowChange =
  | { kind: "role"; member: MemberResponse; role: string }
  | { kind: "remove"; member: MemberResponse };

export type MemberChange = { kind: "add"; email: string; role: string } | RowChange;

export type Ending =
  | "done"
  // 403: not an admin here any more (ROLE_NOT_PERMITTED), or not a member
  // (ORG_ACCESS_DENIED). The list read again says which.
  | "not-admin"
  // 409: no admin would be left.
  | "last-admin"
  // 404: the member had gone already.
  | "gone"
  // The three answers to adding someone.
  | "bad-email"
  | "no-account"
  | "already-here"
  // 429.
  | "wait"
  // No answer came, and the list does not show the change.
  | "no-answer"
  // No answer came, and the list could not be read either.
  | "unknown";

export interface Settled {
  ending: Ending;
  // The list as it is now. Null when it could not be read, or is no longer this
  // person's to read.
  members: MemberResponse[] | null;
  // Who the person is now, when the change could have changed that. Null when it
  // was not read, or could not be.
  now: WhoAndWhere | null;
}

const ENDINGS: Readonly<Record<string, Ending>> = {
  LAST_ADMIN: "last-admin",
  MEMBER_NOT_FOUND: "gone",
  USER_NOT_FOUND: "no-account",
  ALREADY_MEMBER: "already-here",
};

// Anything else leaves it open whether the change was made.
function endingOf(err: unknown): Ending {
  if (!(err instanceof ApiError)) return "unknown";
  if (err.status === 403) return "not-admin";
  if (err.status === 422) return "bad-email";
  if (err.status === 429) return "wait";
  return ENDINGS[readEnvelopeCode(err.body) ?? ""] ?? "unknown";
}

async function send(organizationId: string, change: MemberChange): Promise<Ending> {
  try {
    if (change.kind === "add") {
      await addMember(organizationId, { email: change.email, role: change.role });
    } else if (change.kind === "role") {
      await changeMemberRole(organizationId, change.member.user_id, change.role);
    } else {
      await removeMember(organizationId, change.member.user_id);
    }
    return "done";
  } catch (err) {
    return endingOf(err);
  }
}

// The api lowers the case of an address after its @ and keeps the rest.
const address = (email: string) => {
  const at = email.lastIndexOf("@");
  return email.slice(0, at) + email.slice(at).toLowerCase();
};

export function memberWithEmail(
  members: readonly MemberResponse[] | null,
  email: string,
): MemberResponse | undefined {
  return members?.find((one) => one.email !== null && address(one.email) === address(email));
}

function shows(members: readonly MemberResponse[], change: MemberChange): boolean {
  if (change.kind === "add") return memberWithEmail(members, change.email) !== undefined;
  const member = members.find((one) => one.user_id === change.member.user_id);
  return change.kind === "role" ? member?.role === change.role : member === undefined;
}

export async function settleMemberChange(
  change: MemberChange,
  {
    organizationId,
    myId,
    readList,
    readAgain,
  }: {
    organizationId: string;
    myId: string;
    // Null when the list cannot be read.
    readList: () => Promise<MemberResponse[] | null>;
    readAgain: ReadAgain;
  },
): Promise<Settled> {
  const sent = await send(organizationId, change);

  // First, because the list is another one for a person who is not an admin, and
  // none at all for one who has left.
  const mine = change.kind !== "add" && change.member.user_id === myId;
  const now = mine || sent === "not-admin" ? await readAgain() : null;
  const left =
    now !== null && !now.meResponse.memberships.some((m) => m.organization_id === organizationId);
  const members = left ? null : await readList();

  let ending = sent;
  if (sent === "unknown") {
    if (left && change.kind === "remove") ending = "done";
    else if (members !== null) ending = shows(members, change) ? "done" : "no-answer";
  }
  return { ending, members, now };
}
