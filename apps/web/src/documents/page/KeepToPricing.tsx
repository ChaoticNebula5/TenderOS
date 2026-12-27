import { useId, useState } from "react";
import { ApiError, apiErrorCode, setDocumentKind } from "../../api/client";
import type { DocumentResponse } from "../../api/client";
import { Button } from "../../components/ui/Button";
import type { Actions } from "../../home/bidState";
import { holdsPrices } from "./itemWords";
import { notSaidFor, takenFrom, whatKindDoes, whatOlderDo } from "./questionWords";
import { useRequirementsOnce } from "./useDocumentsPage";
import type { PageFile } from "./versions";
import "./KeepToPricing.css";

// "Keep it to the pricing roles", inside "Which file is it?" (ItemQuestion.tsx)
// and in the file's own row (KeepOffer.tsx).
//
// The person said that an Excel file holds our prices, and the bid had that
// file already, open to everyone. The api keeps the kind such a file has, so
// what they said has done nothing yet: this button does it. It makes the file
// the price workbook, as "What is this file?" would, and with its refusals.
//
// The file may be one the client sent. Then the requirements taken from it are
// put in question, and that is said before the press, as it is there.

interface KeepToPricingProps {
  tenderId: string;
  // The file, as the bid has it. Its older versions close with it.
  file: PageFile;
  // In a row it is words to press, as "Not the tender? Say what it is" is.
  inRow?: boolean;
  actions: Actions;
  organisation: string | null;
  read: boolean | null;
  signedOff: boolean;
  closed: boolean;
  runKey: string | null;
  // The question is saving its own answer.
  disabled?: boolean;
  onKeeping: (going: boolean) => void;
  onKept: (doc: DocumentResponse) => void;
  // Why it did not work, and whether the page has the file wrong.
  onRefused: (words: string, changed: boolean) => void;
}

export function KeepToPricing({
  tenderId,
  file,
  inRow = false,
  actions,
  organisation,
  read,
  signedOff,
  closed,
  runKey,
  disabled = false,
  onKeeping,
  onKept,
  onRefused,
}: KeepToPricingProps) {
  const { doc } = file;
  const id = useId();
  const [busy, setBusy] = useState(false);
  const fromClient = file.list === "client" && read === true;
  const requirements = useRequirementsOnce(tenderId, fromClient, runKey);
  const does = whatKindDoes({
    doc,
    chosen: "pricing_workbook",
    taken: fromClient ? takenFrom(requirements, doc.id) : undefined,
    read,
    signedOff,
    closed,
    actions,
    roles: null,
    organisation,
  });
  const notes = [
    whatOlderDo(file, "pricing_workbook", actions),
    does,
    actions.has("view_pricing") ? null : holdsPrices.cannotOpen,
  ].filter((words) => words !== null);
  const describedBy = notes.length > 0 ? id : undefined;

  async function keep() {
    setBusy(true);
    onKeeping(true);
    try {
      onKept(await setDocumentKind(doc.id, "pricing_workbook"));
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      const code = apiErrorCode(err);
      setBusy(false);
      onKeeping(false);
      onRefused(
        notSaidFor(status, code),
        code === "DOCUMENT_SUPERSEDED" || code === "DOCUMENT_BEING_READ" || status === 404,
      );
    }
  }

  return (
    <div className={inRow ? "keep-to-pricing keep-to-pricing--row" : "keep-to-pricing"}>
      {inRow ? (
        <button
          type="button"
          className="open-file file-row__ask"
          aria-disabled={busy || undefined}
          aria-describedby={describedBy}
          onClick={busy ? undefined : () => void keep()}
        >
          {busy ? holdsPrices.keeping : holdsPrices.keep}
        </button>
      ) : (
        <Button
          busy={busy}
          busyLabel={holdsPrices.keeping}
          disabled={disabled}
          aria-describedby={describedBy}
          onClick={() => void keep()}
        >
          {holdsPrices.keep}
        </Button>
      )}
      {notes.length > 0 && (
        <p id={id} className="keep-to-pricing__notes">
          {notes.join(" ")}
        </p>
      )}
    </div>
  );
}
