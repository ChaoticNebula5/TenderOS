import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MemberResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { Confirm } from "../components/ui/Confirm";
import { SelectField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { Pill } from "../components/ui/Pill";
import { initials } from "../format/initials";
import { roleWords } from "../format/role";
import { focusIsFree } from "./focusIsFree";
import { ONLY_ADMIN } from "./memberWords";
import { aRole } from "./roleFacts";
import type { RowChange } from "./settleMemberChange";

// One person in the organisation: who they are, their role and, for an admin,
// changing the role and removing them.
//
// Picking a role saves nothing until "Save role". On a closed list every arrow
// key picks, so a person on their way down the list would otherwise give out
// each role they pass, admin included.

interface MemberRowProps {
  member: MemberResponse;
  isMe: boolean;
  // The person looking is an admin here.
  canManage: boolean;
  // The only admin there is, who can neither leave nor change.
  onlyAdmin: boolean;
  // Every role, in the api's order. Null while it is not known.
  roles: readonly string[] | null;
  organizationName: string;
  // Where leaving takes the person looking, or null for nowhere.
  nextOrganization: string | null;
  // What came of the last thing done to this person.
  said: { tone: "done" | "failed"; words: string } | null;
  // A role was picked, or a question opened or put away.
  onBegin: () => void;
  // True once there is nothing more to do here: done, or not possible any more.
  onChange: (change: RowChange) => Promise<boolean>;
}

export function MemberRow({
  member,
  isMe,
  canManage,
  onlyAdmin,
  roles,
  organizationName,
  nextOrganization,
  said,
  onBegin,
  onChange,
}: MemberRowProps) {
  // The role picked and not saved, with the one it would replace.
  const [pick, setPick] = useState<{ from: string; to: string } | null>(null);
  const [asking, setAsking] = useState<"role" | "remove" | null>(null);
  const [busy, setBusy] = useState<"role" | "remove" | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const list = useRef<HTMLSelectElement>(null);
  const focusList = useRef(false);
  const nameId = useId();

  const picked = pick !== null && pick.from === member.role ? pick.to : null;
  // Somebody else changed the role while a pick was waiting. The pick was made
  // against the old role, so it is dropped.
  const overtaken = pick !== null && picked === null && pick.to !== member.role;

  // "Save role" goes once the role is saved, and the list is open to picks again
  // in the same render.
  useLayoutEffect(() => {
    if (!focusList.current) return;
    focusList.current = false;
    list.current?.focus();
  });

  async function run(change: RowChange) {
    setBusy(change.kind);
    const settled = await onChange(change);
    setBusy(null);
    if (!settled) return;
    focusList.current = change.kind === "role" && focusIsFree(row.current);
    setAsking(null);
    setPick(null);
  }

  function ask(about: "role" | "remove" | null) {
    onBegin();
    setAsking(about);
  }

  const changeRole = (role: string) => void run({ kind: "role", member, role });

  function pickRole(role: string) {
    onBegin();
    setPick(role === member.role ? null : { from: member.role, to: role });
  }

  const remove = () => void run({ kind: "remove", member });
  const controls = canManage && !onlyAdmin;
  const error = said?.tone === "failed" ? said.words : null;
  const asks = { busy: busy !== null, error, onKeep: () => ask(null) };

  return (
    <li ref={row} className="member" data-member={member.user_id}>
      <span className="member__circle" aria-hidden="true">
        {initials(member.display_name)}
      </span>
      <div className="member__who">
        <p id={nameId} className="member__name">
          {member.display_name}
          {isMe && " (you)"}
        </p>
        {canManage && member.email !== null && <p className="member__email">{member.email}</p>}
      </div>

      <div className="member__controls">
        {controls && roles !== null ? (
          <SelectField
            ref={list}
            label={`Role of ${member.display_name}`}
            hideLabel
            help={picked !== null && busy !== "role" ? "Not saved yet" : undefined}
            value={picked ?? member.role}
            disabled={busy !== null || asking !== null}
            onChange={(event) => pickRole(event.target.value)}
          >
            {roles.map((role) => (
              <option key={role} value={role}>
                {roleWords(role)}
              </option>
            ))}
          </SelectField>
        ) : (
          <Pill tone="neutral">{roleWords(member.role)}</Pill>
        )}
        {controls && picked !== null && (
          <Button
            aria-describedby={nameId}
            // The question has its own button while it is open.
            busy={busy === "role" && asking !== "role"}
            busyLabel="Saving..."
            disabled={busy !== null}
            // One's own role is asked about first, however often this is pressed.
            onClick={() => (isMe ? ask("role") : changeRole(picked))}
          >
            Save role
          </Button>
        )}
        {controls && (
          <Button
            variant="text-alarm"
            aria-describedby={nameId}
            disabled={busy !== null}
            onClick={() => ask("remove")}
          >
            {isMe ? "Leave" : "Remove"}
          </Button>
        )}
        {canManage && onlyAdmin && <p className="member__locked">{ONLY_ADMIN}</p>}
      </div>

      {controls && asking === "role" && picked !== null && (
        <div className="member__below">
          <Confirm
            {...asks}
            question="Stop being an admin?"
            confirmLabel="Change my role"
            busyLabel="Changing..."
            keepLabel="Stay admin"
            onConfirm={() => changeRole(picked)}
          >
            You will be {aRole(picked)} here. Only another admin can change it back.
          </Confirm>
        </div>
      )}
      {controls && asking === "remove" && (
        <div className="member__below">
          {isMe ? (
            <Confirm
              {...asks}
              question={`Leave ${organizationName}?`}
              confirmLabel="Leave"
              busyLabel="Leaving..."
              keepLabel="Stay"
              onConfirm={remove}
            >
              You lose access to its bids at once.{" "}
              {nextOrganization === null
                ? "You will be in no organisation until an admin adds you to one."
                : `You will then be in ${nextOrganization}.`}
            </Confirm>
          ) : (
            <Confirm
              {...asks}
              question={`Remove ${member.display_name}?`}
              confirmLabel="Remove"
              busyLabel="Removing..."
              keepLabel="Keep them"
              onConfirm={remove}
            >
              They lose access at their next request. Their decisions and edits stay in each
              bid&apos;s history, with their name.
            </Confirm>
          )}
        </div>
      )}

      {overtaken && controls && (
        <div className="member__below">
          <Notice variant="warning" status>
            {isMe ? "Your" : "Their"} role changed to {roleWords(member.role)}. Pick again if you
            still want to change it.
          </Notice>
        </div>
      )}
      {said !== null && (asking === null || said.tone === "done") && (
        <div className="member__below">
          {said.tone === "done" ? (
            <Notice variant="done">{said.words}</Notice>
          ) : (
            <Notice variant="failed" alert>
              {said.words}
            </Notice>
          )}
        </div>
      )}
    </li>
  );
}
