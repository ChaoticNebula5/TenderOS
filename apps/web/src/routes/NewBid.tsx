import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { createTender } from "../api/client";
import type { MeMembership, MeResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { TextField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import type { Actions } from "../home/bidState";
import { DropZone } from "../home/DropZone";
import { attemptKeys } from "../newbid/attemptKeys";
import { BidPreview } from "../newbid/BidPreview";
import { VALUE_EXAMPLES, readBidValue } from "../newbid/bidValue";
import { EMPTY_FORM, draftBid, readForm } from "../newbid/draftBid";
import type { BidForm } from "../newbid/draftBid";
import { filesToSend, holdFiles, removeHeld } from "../newbid/heldFiles";
import type { HeldFile } from "../newbid/heldFiles";
import { HeldList } from "../newbid/HeldList";
import {
  ALREADY_HELD,
  CLIENT_REFUSED,
  CREATING,
  DATE_UNFINISHED,
  HELD_TITLE,
  NAME_REFUSED,
  NO_ORGANISATION,
  SENT_ONCE_CREATED,
  TIME_NEEDS_A_DATE,
  TIME_NEEDS_A_DATE_OR_NONE,
  TIME_UNFINISHED,
  cannotCreate,
  createButton,
  createFailed,
  dueReadBack,
  heldSaid,
  readBackSaid,
  removedSaid,
  valueReadBack,
} from "../newbid/newBidWords";
import type { ReadBack } from "../newbid/newBidWords";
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
// - The name is the bid's title, so its field is set as one. Under the date
//   and the value, what was understood is read back large enough to catch a
//   slip: the days left with the date in full, the amount in figures and in
//   words.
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
// The words are in newbid/newBidWords.ts; what the fields mean is worked out
// in newbid/draftBid.ts. This file holds what is typed and lays it out.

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

// Which fields show what is wrong with them. A field is left alone while it
// is first typed in; it says what is wrong once it is left, or once the form
// is sent. The value is not here: its refusal is held as the sentence itself
// (valueRefused, below).
interface Shown {
  // The bid's name and the client's, both only once the form is sent.
  names: boolean;
  due: boolean;
}

// A date or time field with only some of its parts typed gives no text at
// all, so the browser is asked (validity.badInput).
interface HalfTyped {
  date: boolean;
  time: boolean;
}

function NewBidForm({ me, here }: { me: MeResponse; here: MeMembership }) {
  const navigate = useNavigate();
  const uploads = useUploads();
  const announce = useAnnounce();
  const actions: Actions = useMemo(() => new Set(here.actions), [here.actions]);
  const mayAddFiles = actions.has("upload_client_docs");

  const [typed, setTyped] = useState<BidForm>(EMPTY_FORM);
  const [held, setHeld] = useState<readonly HeldFile[]>([]);
  const [shown, setShown] = useState<Shown>({ names: false, due: false });
  const [half, setHalf] = useState<HalfTyped>({ date: false, time: false });
  // The refusal the value's field is showing. It is not worked out again at
  // every key: "3,84,0" is on its way to "3,84,00,000", and a sentence that
  // came and went as it was typed would move everything under it. It is set
  // when the field is left or the form is sent, and goes once the amount can
  // be read.
  const [valueRefused, setValueRefused] = useState<string | null>(null);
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
  const dateField = useRef<HTMLInputElement>(null);
  const timeField = useRef<HTMLInputElement>(null);
  const docs = useRef<HTMLDivElement>(null);
  // One page's tries: the same details carry the same key (attemptKeys.ts).
  const [keys] = useState(attemptKeys);
  // What was last said for each field, so leaving it twice says it once.
  const said = useRef<Record<string, string>>({});
  // The page was left while the bid was being created: its answer then does
  // nothing here.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const dueSaid = useId();
  const valueSaid = useId();
  const docsLabel = useId();

  const read = readForm(typed);
  const sending = mayAddFiles ? filesToSend(held) : [];
  const set = (field: keyof BidForm) => (event: ChangeEvent<HTMLInputElement>) => {
    const { value, validity } = event.target;
    setTyped((now) => ({ ...now, [field]: value }));
    // A date or a time just finished is no longer half typed.
    if (field === "date" || field === "time") {
      setHalf((now) => ({ ...now, [field]: validity.badInput }));
    }
    // A refusal that is showing goes once the amount can be read, or is
    // cleared. While it still cannot be read the sentence stays as it is.
    if (field === "value" && readBidValue(value).kind !== "refused") setValueRefused(null);
  };
  const halfTypedNow = (): HalfTyped => ({
    date: dateField.current?.validity.badInput ?? false,
    time: timeField.current?.validity.badInput ?? false,
  });

  // ---- what is wrong with each field, and whether it says so yet
  function dueProblems(at: HalfTyped): { date: string | null; time: string | null } {
    const date =
      at.date || read.due.kind === "unfinished"
        ? DATE_UNFINISHED
        : read.due.kind === "time-alone"
          ? TIME_NEEDS_A_DATE_OR_NONE
          : null;
    return { date, time: at.time ? TIME_UNFINISHED : null };
  }
  const nameWrong = shown.names && read.nameProblem ? NAME_REFUSED[read.nameProblem] : null;
  const clientWrong = shown.names && read.clientProblem ? CLIENT_REFUSED[read.clientProblem] : null;
  const dueWrong = shown.due ? dueProblems(half) : { date: null, time: null };
  const valueWrong = valueRefused;

  // ---- what was understood, read back
  const dueStands = dueWrong.date === null && dueWrong.time === null;
  const dueRead = dueStands ? dueReadBack(read.due) : null;
  // While a time is first typed in, what it still needs is said in plain ink.
  const timeAlone = dueStands && read.due.kind === "time-alone" ? TIME_NEEDS_A_DATE : null;
  const valueRead = valueReadBack(read.value);
  // An amount that cannot be read yet, with no refusal showing: its line is
  // kept, empty, so nothing under the field moves as it is typed.
  const valueLineKept = read.value.kind === "refused" && valueWrong === null;

  function sayOnce(field: string, words: string | null) {
    if (words === null || said.current[field] === words) return;
    said.current[field] = words;
    announce(words);
  }

  // Leaving the date and the time together: going from one to the other is
  // not leaving them.
  function leaveDue() {
    const at = halfTypedNow();
    setHalf(at);
    setShown((before) => ({ ...before, due: true }));
    const wrong = dueProblems(at);
    const back = dueReadBack(read.due);
    sayOnce(
      "due",
      wrong.date ?? wrong.time ?? (back === null ? null : readBackSaid("Due date", back)),
    );
  }

  // Leaving the value is when it is refused, or stops being.
  function leaveValue() {
    const refused = read.value.kind === "refused" ? read.value.reason : null;
    setValueRefused(refused);
    sayOnce(
      "value",
      refused ?? (valueRead === null ? null : readBackSaid("Estimated value", valueRead)),
    );
  }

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
    const at = halfTypedNow();
    const { body } = read;
    if (body === null || at.date || at.time) {
      // Every field says what is wrong with it, and focus goes to the first.
      flushSync(() => {
        setHalf(at);
        setShown({ names: true, due: true });
        setValueRefused(read.value.kind === "refused" ? read.value.reason : null);
      });
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }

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
          {/* While the bid is being created each field is read-only: what
              was sent is what it shows, and nothing typed then is lost
              without a word. Not disabled, which would drop the focus and
              take the field out of the Tab order. */}
          <div className="new-bid__details">
            <div className="new-bid__name">
              <TextField
                label="Bid name"
                placeholder="What your team will call it"
                value={typed.name}
                onChange={set("name")}
                readOnly={creating}
                error={nameWrong}
              />
            </div>
            <div className="new-bid__pair">
              <TextField
                label="Client"
                optional
                placeholder="Who issued the tender"
                value={typed.client}
                onChange={set("client")}
                readOnly={creating}
                error={clientWrong}
              />
              <TextField
                label="Tender number"
                optional
                placeholder="As on the notice"
                // The api keeps at most 100 characters of it.
                maxLength={100}
                value={typed.tenderNumber}
                onChange={set("tenderNumber")}
                readOnly={creating}
              />
            </div>
            <div>
              <div
                className="new-bid__pair"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) leaveDue();
                }}
              >
                <TextField
                  ref={dateField}
                  label="Due date"
                  optional
                  type="date"
                  value={typed.date}
                  onChange={set("date")}
                  readOnly={creating}
                  error={dueWrong.date}
                  describedBy={dueRead !== null || timeAlone !== null ? dueSaid : undefined}
                />
                <TextField
                  ref={timeField}
                  label="Time, IST"
                  optional
                  type="time"
                  value={typed.time}
                  onChange={set("time")}
                  readOnly={creating}
                  error={dueWrong.time}
                  describedBy={dueRead !== null || timeAlone !== null ? dueSaid : undefined}
                />
              </div>
              <ReadBackLine id={dueSaid} read={dueRead} plain={timeAlone} />
            </div>
            <div>
              <TextField
                label="Estimated value in rupees"
                optional
                inputMode="text"
                placeholder={VALUE_EXAMPLES}
                value={typed.value}
                onChange={set("value")}
                onBlur={leaveValue}
                readOnly={creating}
                error={valueWrong}
                describedBy={valueRead !== null ? valueSaid : undefined}
              />
              <ReadBackLine id={valueSaid} read={valueRead} kept={valueLineKept} />
            </div>
          </div>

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

// What was understood of a field, under it: the figure in the title face at
// the section step, and the same thing in full beside it. Or one plain
// sentence. Nothing drawn when there is nothing to say, unless the line is
// kept: then it is there and empty, as high as a figure's line, so what is
// under the field does not move while the field is typed in. The empty line
// is not the field's description, and a screen reader does not meet it.
function ReadBackLine({
  id,
  read,
  plain = null,
  kept = false,
}: {
  id: string;
  read: ReadBack | null;
  plain?: string | null;
  kept?: boolean;
}) {
  if (read === null && plain === null) {
    if (!kept) return null;
    return (
      <p className="new-bid__said" aria-hidden="true">
        {/* A read-back's two parts, each holding a space that does not
            collapse: the line is laid out as a figure's is, to the pixel. */}
        <span className="new-bid__figure">{"\u00a0"}</span>{" "}
        <span className="new-bid__full">{"\u00a0"}</span>
      </p>
    );
  }
  return (
    <p id={id} className="new-bid__said">
      {read === null ? (
        plain
      ) : (
        <>
          <span
            className={read.passed ? "new-bid__figure new-bid__figure--passed" : "new-bid__figure"}
          >
            {read.figure}
          </span>{" "}
          <span className="new-bid__full">{read.full}</span>
        </>
      )}
    </p>
  );
}
