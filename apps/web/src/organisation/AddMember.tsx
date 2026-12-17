import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { SelectField, TextField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { roleWords } from "../format/role";
import { LoadFailure } from "./LoadFailure";
import type { RoleTable } from "./useRoleTable";

// Adding someone who already has a TenderOS account, by the email they signed
// up with. No role is chosen for them: a role gives access to prices and to
// people's contact details, so it is picked and not left as it was.

type Added =
  // words: what to say here, or null when the page says it elsewhere.
  | { ok: true; words: string | null }
  // field: what to put right is the email.
  | { ok: false; field: boolean; words: string };

interface AddMemberProps {
  roles: RoleTable;
  onAdd: (email: string, role: string) => Promise<Added>;
}

const NOTHING = { email: null, role: null, form: null, done: null };

export function AddMember({ roles, onAdd }: AddMemberProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("");
  const [busy, setBusy] = useState(false);
  const [says, setSays] = useState<Record<keyof typeof NOTHING, string | null>>(NOTHING);
  const title = useRef<HTMLHeadingElement>(null);
  const emailBox = useRef<HTMLInputElement>(null);
  const roleList = useRef<HTMLSelectElement>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    const typed = email.trim();
    const missing = {
      ...NOTHING,
      email: typed === "" ? "Enter their email." : null,
      role: role === "" ? "Choose a role." : null,
    };
    setSays(missing);
    if (missing.email !== null) return emailBox.current?.focus();
    if (missing.role !== null) return roleList.current?.focus();

    setBusy(true);
    const answer = await onAdd(typed, role);
    setBusy(false);
    if (answer.ok) {
      setEmail("");
      setRole("");
      setSays({ ...NOTHING, done: answer.words });
      return;
    }
    setSays({ ...NOTHING, [answer.field ? "email" : "form"]: answer.words });
    if (answer.field) emailBox.current?.focus();
  }

  return (
    <Card as="section" aria-busy={roles.roles === null && !roles.failed}>
      <h2 ref={title} className="card__title" tabIndex={-1}>
        Add someone
      </h2>
      <p>
        They need a TenderOS account first. Ask them to sign up, then add the email they used.
        TenderOS has no invitations yet.
      </p>
      {roles.roles === null &&
        (roles.failed ? (
          <LoadFailure
            words="The roles could not be loaded, so no one can be added or changed yet."
            onRetry={roles.read}
            focusAfter={title}
          />
        ) : (
          <SkeletonLines lines={2} />
        ))}
      {roles.roles !== null && (
        // noValidate: the browser's own messages are not in the page's words.
        <form className="add-member" noValidate onSubmit={(event) => void add(event)}>
          <TextField
            ref={emailBox}
            label="Email"
            type="email"
            autoComplete="off"
            value={email}
            error={says.email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <SelectField
            ref={roleList}
            label="Role"
            value={role}
            error={says.role}
            onChange={(event) => setRole(event.target.value)}
          >
            <option value="">Choose a role</option>
            {roles.roles.map((one) => (
              <option key={one.role} value={one.role}>
                {roleWords(one.role)}
              </option>
            ))}
          </SelectField>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Adding...">
            Add
          </Button>
        </form>
      )}
      {says.form !== null && (
        <Notice variant="failed" alert>
          {says.form}
        </Notice>
      )}
      {says.done !== null && <Notice variant="done">{says.done}</Notice>}
    </Card>
  );
}
