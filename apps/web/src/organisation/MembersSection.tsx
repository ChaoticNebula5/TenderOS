import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listMembers } from "../api/client";
import type { MeMembership, MemberResponse, MeResponse } from "../api/client";
import { useReadAgain } from "../auth/readAgain";
import { useCan } from "../auth/useCan";
import { nextAfter } from "../components/ui/nextAfter";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { nameDeciders } from "../gates/people";
import { useAnnounce } from "../shell/announce";
import { AddMember } from "./AddMember";
import { focusIsFree } from "./focusIsFree";
import { LoadFailure } from "./LoadFailure";
import { MemberRow } from "./MemberRow";
import { aboutYou, added, done, notAdded, notDone } from "./memberWords";
import type { Place } from "./memberWords";
import { PageNotice } from "./PageNotice";
import { memberWithEmail, settleMemberChange } from "./settleMemberChange";
import type { MemberChange, RowChange, Settled } from "./settleMemberChange";
import type { RoleTable } from "./useRoleTable";

// The organisation's name and the people in it, and for an admin the ways to
// change who they are. Organisation.tsx gives it a key, so another organisation
// starts it afresh.
//
// A row stays until the server has answered and the list has been read again.
// readList() is the one place that changes the list.

interface MembersSectionProps {
  me: MeResponse;
  here: MeMembership;
  roleTable: RoleTable;
  // What the page says about the person themself, at its top.
  moved: string | null;
  onMoved: (words: string | null, organizationId: string | null) => void;
}

type Said = { at: string; tone: "done" | "failed"; words: string };
// Where a message about the list itself is said, since a row has gone with the
// person.
const LIST = "list";

export function MembersSection({ me, here, roleTable, moved, onMoved }: MembersSectionProps) {
  const organizationId = here.organization_id;
  const myId = me.user.id;
  const canManage = useCan("manage_users_roles");
  const readAgain = useReadAgain();
  const announce = useAnnounce();
  const [members, setMembers] = useState<MemberResponse[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [focusOn, setFocusOn] = useState<{ userId: string | null } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef<HTMLUListElement>(null);

  // Two reads can be out at once. The answer to the one sent last is the list.
  const turns = useRef({ sent: 0, shown: 0 });
  const readList = useCallback(async () => {
    const turn = ++turns.current.sent;
    const fresh = await listMembers(organizationId).catch(() => null);
    if (turn > turns.current.shown) {
      turns.current.shown = turn;
      setFailed(fresh === null);
      if (fresh !== null) setMembers(fresh);
    }
    return fresh;
  }, [organizationId]);

  // Again when the person's own role or name changes: an admin is sent emails,
  // and the list is in order of name.
  useEffect(() => {
    void readList();
  }, [readList, canManage, me.user.display_name]);

  const rowOf = (userId: string | null) =>
    [...(rows.current?.children ?? [])].find((row) => row.getAttribute("data-member") === userId) ??
    null;

  // A control of that person's, or the list's heading when there is none.
  useLayoutEffect(() => {
    if (focusOn === null) return;
    const control = rowOf(focusOn.userId)?.querySelector<HTMLElement>("select, button");
    (control ?? heading.current)?.focus();
  }, [focusOn]);

  const place: Place = { me, organizationId, organizationName: here.organization_name };
  const settle = (change: MemberChange): Promise<Settled> =>
    settleMemberChange(change, { organizationId, myId, readList, readAgain });

  // What was said about the last change goes when the next one is begun.
  function startAgain() {
    setSaid(null);
    onMoved(null, null);
  }

  // Says at the top of the page that the person's own place here has changed.
  function saidAboutYou(change: MemberChange, { ending, now }: Settled): boolean {
    const words = aboutYou(change, ending, now, place);
    if (words !== null) onMoved(words, now === null ? organizationId : now.organizationId);
    return words !== null;
  }

  async function changeMember(change: RowChange): Promise<boolean> {
    const userId = change.member.user_id;
    const before = (members ?? []).map((one) => one.user_id);
    startAgain();
    const settled = await settle(change);
    const { ending, members: after } = settled;
    if (saidAboutYou(change, settled)) return true;

    // The row may have gone, and with it the button that was pressed.
    const free = focusIsFree(rowOf(userId));
    const left = (id: string) => after?.some((one) => one.user_id === id) ?? false;

    if (ending === "done") {
      const words = done(change);
      setSaid({ at: change.kind === "role" ? userId : LIST, tone: "done", words });
      announce(words);
      if (change.kind === "remove" && free) {
        setFocusOn({ userId: nextAfter(before, userId, left) });
      }
      return true;
    }
    const words = notDone(change, ending);
    const over = ending === "gone" || ending === "last-admin";
    setSaid({ at: ending === "gone" ? LIST : userId, tone: "failed", words });
    if (over && free) setFocusOn({ userId: null });
    return over;
  }

  async function addMember(email: string, role: string) {
    const change: MemberChange = { kind: "add", email, role };
    startAgain();
    const settled = await settle(change);
    // Said at the top of the page. The form goes with the admin's other controls.
    if (saidAboutYou(change, settled)) return { ok: true as const, words: null };
    if (settled.ending !== "done") {
      return { ok: false as const, ...notAdded(settled.ending, email, settled.members, me) };
    }
    const words = added(memberWithEmail(settled.members, email), role);
    announce(words);
    return { ok: true as const, words };
  }

  const admins = (members ?? []).filter((one) => one.role === "admin");
  // Leaving takes them to the first of the others, as the app picks it.
  const next = me.memberships.find((m) => m.organization_id !== organizationId);

  return (
    <>
      <header className="organisation__head">
        <h1>{here.organization_name}</h1>
        <p className="organisation__lead">
          {members !== null && (
            <>
              {members.length} {members.length === 1 ? "person" : "people"} in this
              organisation.{" "}
            </>
          )}
          Only admins change who is here and what role they hold.
          {!canManage && admins.length > 0 && <> Ask {nameDeciders(admins, myId)}.</>}
        </p>
        <PageNotice words={moved} />
      </header>

      <section aria-busy={members === null && !failed}>
        <h2 ref={heading} tabIndex={-1}>
          Members
        </h2>
        {said?.at === LIST &&
          (said.tone === "done" ? (
            <Notice variant="done">{said.words}</Notice>
          ) : (
            <Notice variant="warning" alert>
              {said.words}
            </Notice>
          ))}
        {failed && (
          <LoadFailure
            words={
              members === null
                ? "Members could not be loaded."
                : "This list may be out of date. It could not be read again."
            }
            variant={members === null ? "failed" : "warning"}
            onRetry={async () => {
              await readAgain();
              return (await readList()) !== null;
            }}
            focusAfter={heading}
          />
        )}
        {members === null && !failed && <SkeletonLines lines={5} />}
        {members !== null && (
          <ul ref={rows} className="members">
            {members.map((member) => {
              const isMe = member.user_id === myId;
              return (
                <MemberRow
                  key={member.user_id}
                  member={member}
                  isMe={isMe}
                  canManage={canManage}
                  onlyAdmin={member.role === "admin" && admins.length === 1}
                  roles={roleTable.roles?.map((one) => one.role) ?? null}
                  organizationName={here.organization_name}
                  nextOrganization={next?.organization_name ?? null}
                  said={said?.at === member.user_id ? said : null}
                  onBegin={startAgain}
                  onChange={changeMember}
                />
              );
            })}
          </ul>
        )}
        {canManage && members?.length === 1 && (
          <EmptyState title="Only you are here">
            Add the people you work with below. They need a TenderOS account first.
          </EmptyState>
        )}
      </section>

      {canManage && <AddMember roles={roleTable} onAdd={addMember} />}
    </>
  );
}
