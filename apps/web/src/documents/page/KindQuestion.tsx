import { useId, useState } from "react";
import { ApiError, apiErrorCode, setDocumentKind } from "../../api/client";
import type { BidDocumentKind, DocumentResponse, RolePermissionsResponse } from "../../api/client";
import { Button } from "../../components/ui/Button";
import type { Actions } from "../../home/bidState";
import { Question } from "./Question";
import {
  KIND,
  KIND_GROUPS,
  KIND_TITLE,
  kindAllowed,
  notSaidFor,
  whatKindDoes,
  whatOlderDo,
  whoCanOpen,
  whoSaidKind,
} from "./questionWords";
import type { QuestionFacts } from "./questionWords";
import "./KindQuestion.css";

// "What is this file?": ten answers in two groups, what the client sent and
// what is ours. The answer decides which list the file is in, whether its
// requirements are read, and who can open it, so all three are said under the
// choice before it is saved.
//
// Who can open it is the line that matters most: a priced PDF of ours cannot be
// given the kind that closes it, and nothing else would say so.

interface KindQuestionProps {
  facts: QuestionFacts;
  actions: Actions;
  roles: readonly RolePermissionsResponse[] | null;
  organisation: string | null;
  onLeave: () => void;
  onSaved: (doc: DocumentResponse, kind: BidDocumentKind) => void;
  // The api answered that the file is not as this page has it.
  onChanged: () => void;
}

export function KindQuestion({
  facts,
  actions,
  roles,
  organisation,
  onLeave,
  onSaved,
  onChanged,
}: KindQuestionProps) {
  const { doc } = facts.file;
  const id = useId();
  const [chosen, setChosen] = useState<string>(doc.doc_type);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A kind of ours the page does not know: nothing is chosen until a person
  // chooses, and the first answer has the focus.
  const known = KIND_GROUPS.some(({ kinds }) => kinds.some(({ kind }) => kind === chosen));
  const kind = known ? (chosen as BidDocumentKind) : null;
  const kindFacts =
    kind === null ? null : { ...facts, doc, chosen: kind, actions, roles, organisation };
  const does = kindFacts === null ? null : whatKindDoes(kindFacts);
  const olderDo = kind === null ? null : whatOlderDo(facts.file, kind, actions);

  async function save() {
    // As it was: nothing to send.
    if (kind === null || kind === doc.doc_type) {
      onLeave();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(await setDocumentKind(doc.id, kind), kind);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      const code = apiErrorCode(err);
      setError(notSaidFor(status, code));
      setBusy(false);
      if (code === "DOCUMENT_SUPERSEDED" || code === "DOCUMENT_BEING_READ" || status === 404) {
        onChanged();
      }
    }
  }

  return (
    <Question
      title={KIND_TITLE}
      says={whoSaidKind(doc)}
      busy={busy}
      error={error}
      onLeave={onLeave}
      buttons={
        <>
          <Button variant="primary" busy={busy} busyLabel={KIND.busy} onClick={() => void save()}>
            {KIND.save}
          </Button>
          <Button variant="text" disabled={busy} onClick={onLeave}>
            {KIND.leave}
          </Button>
        </>
      }
    >
      <div className="kind-question__groups">
        {KIND_GROUPS.map((group, at) => (
          <fieldset
            key={group.title}
            className="kind-question__group"
            disabled={busy}
            aria-describedby={`${id}-note-${at}`}
          >
            <legend>{group.title}</legend>
            <p id={`${id}-note-${at}`} className="kind-question__note">
              {group.note}
            </p>
            {group.kinds.map(({ kind: one, words }) => (
              <label key={one} className="docs-choice">
                <input
                  type="radio"
                  // One name for both groups: a file is one thing.
                  name={`${id}-kind`}
                  checked={chosen === one}
                  disabled={!kindAllowed(one, doc)}
                  data-first={(known ? chosen === one : one === "rfp") ? "" : undefined}
                  onChange={() => setChosen(one)}
                />
                <span className="docs-choice__words">{words}</span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      {kindFacts !== null && (
        <div className="kind-question__does" aria-live="polite">
          <p>{whoCanOpen(kindFacts)}</p>
          {olderDo !== null && <p>{olderDo}</p>}
          {does !== null && <p>{does}</p>}
        </div>
      )}
    </Question>
  );
}
