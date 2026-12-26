import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createTender } from "../api/client";
import type { MeMembership, MeResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { EMPTY_FORM } from "../bidform/bidForm";
import { BidFields } from "../bidform/BidFields";
import { useBidFields } from "../bidform/useBidFields";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Notice } from "../components/ui/Notice";
import type { Actions } from "../home/bidState";
import { DropZone } from "../home/DropZone";
import { attemptKeys } from "../newbid/attemptKeys";
import { BidPreview } from "../newbid/BidPreview";
import { draftBid } from "../newbid/draftBid";
import { filesToSend, holdFiles, removeHeld } from "../newbid/heldFiles";
import type { HeldFile } from "../newbid/heldFiles";
import { HeldList } from "../newbid/HeldList";
import {
  ALREADY_HELD,
  CREATING,
  HELD_TITLE,
  NO_ORGANISATION,
  SENT_ONCE_CREATED,
  cannotCreate,
  createButton,
  createFailed,
  heldSaid,
  removedSaid,
} from "../newbid/newBidWords";
import { whoStartsABid } from "../organisation/roleFacts";
import { useRoleTable } from "../organisation/useRoleTable";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import { useUploads } from "../uploads/uploadsContext";
import "./NewBid.css";

// New bid, at /tenders/new (DESIGN.md, Screen patterns: New bid). The bid's
// details on the left and its tender documents on the right, then the bid as
// Home will show it, then the buttons.
//
// - The fields, what each refuses and what is read back under them are shared
//   with Edit details (bidform/).
// - Only the name is needed. A date or a value that cannot be read stops the
//   form too, beside its field, and so does a name or a client the api would
//   refuse: none is ever sent as something else, cut short, or left out
//   without a word. An amount is not refused while it is being
//   typed, only once its field is left or the form is sent.
// - Files are held in the tab, checked as they are added, and sent once the
//   bid exists: the bid is created, the files held at that moment are given
//   to the upload store, and the bid's page opens. While the bid is being
//   created the fields are read-only, so what they show is what was sent. If
//   creating fails, everything typed and every file stays.
// - Each try carries a key (newbid/attemptKeys.ts), so a try whose answer was
//   lost and a second press make one bid.
// - A person whose role may not create a bid sees who can, and no form.
//
// The words are in newbid/newBidWords.ts and, for the fields,
// bidform/fieldWords.ts. This file holds the files and lays the page out.

export function NewBid() {
  const { meResponse, organizationId } = useAuth();
  usePageTitle("New bid");
  // Signing out: RequireAuth is about to leave for the sign-in page.
  if (!meResponse) return null;
  const here = meResponse.memberships.find((m) => m.organization_id === organizationId);
  if (!here) {
    return (
      <main className="new-bid">
        <h1>New bid</h1>
        <p className="new-bid__lead">{NO_ORGANISATION}</p>
        <Back />
      </main>
    );
  }
  if (!here.actions.includes("create_bid")) return <MayNotCreate here={here} />;
  // Another organisation is another bid: nothing typed for one goes to the next.
  return <NewBidForm key={here.organization_id} me={meResponse} here={here} />;
}

function Back() {
  return (
    <p className="new-bid__back">
      <Link to="/" className={buttonClassName("secondary")}>
        Back to Home
      </Link>
    </p>
  );
}

// In place of a form that would fail: who can start a bid, from the api's own
// table of roles. Nothing is said until that table is read, or cannot be, so
// the sentence does not change under the reader.
function MayNotCreate({ here }: { here: MeMembership }) {
  const { roles, failed } = useRoleTable();
  const known = roles !== null || failed;
  return (
    <main className="new-bid">
      <h1>New bid</h1>
      {known && (
        <p className="new-bid__lead">
          {cannotCreate(here.organization_name, roles === null ? null : whoStartsABid(roles))}
        </p>
      )}
      <Back />
    </main>
  );
}

function NewBidForm({ me, here }: { me: MeResponse; here: MeMembership }) {
  const navigate = useNavigate();
  const uploads = useUploads();
  const announce = useAnnounce();
  const actions: Actions = useMemo(() => new Set(here.actions), [here.actions]);
  const mayAddFiles = actions.has("upload_client_docs");

  const fields = useBidFields(EMPTY_FORM);
  const { read } = fields;
  const [held, setHeld] = useState<readonly HeldFile[]>([]);
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // The files held now, for the moment the bid exists. The create can take
  // seconds, and files can be added and removed while it does; `held` inside
  // create() is still the list as it was when the button was pressed.
  const heldNow = useRef<readonly HeldFile[]>([]);
  function keep(files: readonly HeldFile[]) {
    heldNow.current = files;
    setHeld(files);
  }

  const form = useRef<HTMLFormElement>(null);
  const docs = useRef<HTMLDivElement>(null);
  // One page's tries: the same details carry the same key (attemptKeys.ts).
  const [keys] = useState(attemptKeys);
  // The page was left while the bid was being created: its answer then does
  // nothing here.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const docsLabel = useId();
  const sending = mayAddFiles ? filesToSend(held) : [];

  // ---- the documents
  function hold(files: File[]) {
    const before = heldNow.current;
    const next = holdFiles(before, files);
    const added = next.slice(before.length);
    keep(next);
    announce(added.length === 0 ? ALREADY_HELD : heldSaid(added));
  }

  function remove(file: HeldFile) {
    keep(removeHeld(heldNow.current, file.id));
    announce(removedSaid(file.file.name));
  }

  // The drop zone shows one of its two buttons (DropZone.css, hover: none).
  function focusTheZone() {
    const buttons = [
      ...(docs.current?.querySelectorAll<HTMLButtonElement>(".drop-zone button") ?? []),
    ];
    (buttons.find((button) => button.offsetParent !== null) ?? buttons[0])?.focus();
  }

  // ---- creating
  async function create(event: FormEvent) {
    event.preventDefault();
    if (creating) return;
    const { body } = read;
    // `body` is null exactly when a field stops the form; both are asked so
    // that nothing can be sent without one.
    if (fields.refuse(form.current) || body === null) return;

    setFailure(null);
    setCreating(true);
    try {
      // The bid first: the files need its id. Nothing is sent before it exists.
      const bid = await createTender(
        here.organization_id,
        body,
        keys.keyFor(here.organization_id, body),
      );
      if (!open.current) return;
      // The files held now. `sending` here is the list at the press: one
      // removed since would still go, and one added since would not.
      const going = mayAddFiles ? filesToSend(heldNow.current) : [];
      if (going.length > 0) {
        uploads?.add(
          { tenderId: bid.id, bidName: bid.name, organizationId: bid.organization_id },
          going,
        );
      }
      // In place of this page: Back from the bid does not return to an empty form.
      navigate(`/tenders/${bid.id}`, { replace: true });
    } catch (error) {
      if (!open.current) return;
      // Nothing is cleared: what was typed and every file stay as they are.
      // The count is of the files held now, as above.
      setFailure(createFailed(error, heldNow.current.length));
      setCreating(false);
    }
  }

  return (
    <main className="new-bid">
      <h1>New bid</h1>
      {/* noValidate: the browser's own messages are not in the page's words. */}
      <form
        ref={form}
        className="new-bid__form"
        noValidate
        autoComplete="off"
        onSubmit={(event) => void create(event)}
      >
        <div className={mayAddFiles ? "new-bid__parts" : "new-bid__parts new-bid__parts--alone"}>
          <BidFields fields={fields} readOnly={creating} />

          {mayAddFiles && (
            <div ref={docs} className="new-bid__docs" role="group" aria-labelledby={docsLabel}>
              <p id={docsLabel} className="new-bid__label">
                {HELD_TITLE} <span className="new-bid__optional">(optional)</span>
              </p>
              {held.length > 0 && (
                <HeldList files={held} onRemove={remove} onEmptied={focusTheZone} />
              )}
              <DropZone
                bidName={read.name === "" ? "this bid" : read.name}
                onFiles={hold}
                note={SENT_ONCE_CREATED}
              />
            </div>
          )}
        </div>

        <BidPreview
          bid={draftBid(read, sending.length, here.organization_id)}
          can={actions}
          myId={me.user.id}
        />

        {failure !== null && (
          <Notice variant="failed" alert>
            {failure}
          </Notice>
        )}

        <div className="new-bid__actions">
          <Button type="submit" variant="primary" busy={creating} busyLabel={CREATING}>
            {createButton(sending.length)}
          </Button>
          <Link to="/" className={buttonClassName("secondary")}>
            Cancel
          </Link>
        </div>
      </form>
    </main>
  );
}
