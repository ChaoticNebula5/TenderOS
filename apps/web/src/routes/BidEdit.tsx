import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { BidListItemResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { arriving } from "../bid/arrival";
import { BackToBid } from "../bid/BackToBid";
import { changesOf, formOf, putBack, storedDetails, warningFor } from "../bid/bidChanges";
import type { Change, Conflict, DetailKey, Warning } from "../bid/bidChanges";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import { whoMay } from "../bid/bidWords";
import {
  DETAIL_LABEL,
  EDIT_TITLE,
  LEAVE_IT,
  MOVED_ON,
  NOTHING_CHANGED,
  SAVE,
  SAVE_MANY,
  SAVING,
  cannotEdit,
  changeNote,
  changingTitle,
  conflictWords,
  detailText,
  keepTheirs,
  saveFailed,
  savedWords,
  warningWords,
} from "../bid/editWords";
import { FinishBid } from "../bid/FinishBid";
import { saveDetails } from "../bid/saveDetails";
import { tooSoon } from "../bid/tooSoon";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { useOneBid } from "../bid/useOneBid";
import { BidFields } from "../bidform/BidFields";
import { STILL_SAVED } from "../bidform/fieldWords";
import { useBidFields } from "../bidform/useBidFields";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Notice } from "../components/ui/Notice";
import { useRoleTableOnce } from "../organisation/roleTableOnce";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import "./BidEdit.css";

// Edit details, at /tenders/:tenderId/edit (DESIGN.md, Screen patterns: Edit
// details). The bid's six fields on the left, as New bid has them, and beside
// them what is about to change: each old value struck through, the new one
// large, and what the change does to the final check or to the pack.
//
// - The fields and what each refuses are New bid's (bidform/). What was
//   stored before is judged only once it is changed.
// - bid/bidChanges.ts works out the changes and the warning, and
//   bid/saveDetails.ts saves them: it reads the bid first, and stops when
//   somebody else changed the same detail meanwhile, or when the save would
//   do something no warning here had said.
// - "Finished with this bid?" under them ends an open bid (bid/FinishBid.tsx).
// - Leaving the page loses what was typed, without asking, as New bid does.
// - A person whose role may not edit a bid sees who can, and no form.

export function BidEdit() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh.
  return tenderId ? <BidEditOf key={tenderId} tenderId={tenderId} /> : null;
}

function BidEditOf({ tenderId }: { tenderId: string }) {
  const { bid, gone, failed, readAgain } = useOneBid(tenderId);
  if (gone) return <BidNotHere />;
  if (bid === null) return failed ? <BidNotOpened onCheckAgain={readAgain} /> : <BidLoading />;
  return <EditPage bid={bid} />;
}

function EditPage({ bid }: { bid: BidListItemResponse }) {
  usePageTitle(EDIT_TITLE);
  // In the bid's own organisation, from the first paint.
  const { membership, actions } = useBidOrganisation(bid.organization_id);
  // Signing out: RequireAuth is about to leave for the sign-in page.
  if (membership === null) return null;
  return (
    <main className="bid-edit">
      <div className="bid-edit__head">
        <BackToBid bidId={bid.id} name={bid.name} />
        <h1>{EDIT_TITLE}</h1>
      </div>
      {actions.has("create_bid") ? (
        <EditForm bid={bid} />
      ) : (
        <MayNotEdit organisation={membership.organization_name} />
      )}
    </main>
  );
}

function MayNotEdit({ organisation }: { organisation: string | null }) {
  const roles = useRoleTableOnce();
  return <p className="bid-edit__lead">{cannotEdit(organisation, whoMay(roles, "create_bid"))}</p>;
}

function EditForm({ bid }: { bid: BidListItemResponse }) {
  const navigate = useNavigate();
  const announce = useAnnounce();
  const { meResponse } = useAuth();
  const myId = meResponse?.user.id ?? null;

  // The bid as last read: what the changes are counted against.
  const [stored, setStored] = useState(bid);
  const fields = useBidFields(formOf(bid), { opened: formOf(stored), still: STILL_SAVED });
  const typed = { read: fields.read, halfTyped: fields.halfTyped };
  const changes = changesOf(storedDetails(stored), typed);
  // The bid as ending it last found it: its run may have moved on, or be
  // cancelled, since the form read it. The form's own fields stay with
  // `stored`, so a colleague's change to one is still noticed on Save.
  const [found, setFound] = useState<BidListItemResponse | null>(null);
  const known = found ?? stored;
  const warning = warningFor(known, changes, myId);
  // Something was typed that leaving would lose, whether it can be saved or not.
  const unsaved = changes.length > 0 || !fields.stands;

  const [saving, setSaving] = useState(false);
  const [ending, setEnding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The details somebody else changed while this person was changing them. The
  // stored bid holds theirs, and the change holds this person's.
  const [moved, setMoved] = useState<ReadonlySet<DetailKey>>(new Set());
  const conflicts: Conflict[] = changes
    .filter(({ key }) => moved.has(key))
    .map(({ key, was, now }) => ({ key, theirs: was, mine: now }));
  // The last save stopped for a warning that was not on the form: the warning
  // is then shown with the words for it, until the next save.
  const [warned, setWarned] = useState(false);
  const stopped = warned && warning !== null;

  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const saysId = useId();
  const warningId = useId();
  // When the last save stopped, and the warning of one that had no answer.
  const stoppedAt = useRef<number | null>(null);
  const unanswered = useRef<Warning | null>(null);
  // The page was left while it was saving: its answer then does nothing here.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || ending || tooSoon(stoppedAt.current)) return;
    // A field that is refused stops it, and has the focus now.
    if (fields.refuse(form.current)) return;
    if (changes.length === 0) {
      announce(`${NOTHING_CHANGED}.`);
      return;
    }
    setFailure(null);
    setSaving(true);
    const shown = { warning, myId, unanswered: unanswered.current };
    const end = await saveDetails(stored, fields.typed, typed, shown);
    if (!open.current) return;
    if (end.kind === "saved") {
      const { say, notice: stays } = savedWords(end.warning);
      // In place of this page: Back from the bid does not return to the form.
      navigate(`/tenders/${bid.id}`, { replace: true, state: arriving(say, stays) });
      return;
    }
    if (end.kind === "failed" && end.trouble.at === "unknown") unanswered.current = warning;
    flushSync(() => {
      setSaving(false);
      // The form moves on to the bid as it is now, with this person's own
      // changes kept: what somebody else changed elsewhere shows here too.
      if (end.latest !== null && end.settled !== null) {
        setStored(end.latest);
        setFound(null);
        fields.replace(end.settled.form);
      }
      setMoved(new Set(end.kind === "moved" ? end.settled.conflicts.map(({ key }) => key) : []));
      setWarned(end.kind === "moved" && end.warns);
      setFailure(end.kind === "failed" ? saveFailed(end.trouble) : null);
    });
    if (end.kind === "moved") {
      stoppedAt.current = performance.now();
      notice.current?.focus();
    }
  }

  function keep(key: DetailKey) {
    flushSync(() => {
      fields.replace(putBack(fields.typed, stored, key));
      setMoved((before) => new Set([...before].filter((one) => one !== key)));
    });
    // The button has gone: on to what is still to be decided, or to what is
    // changing now.
    (notice.current ?? heading.current)?.focus();
  }

  return (
    <>
      {/* noValidate: the browser's own messages are not in the page's words. */}
      <form
        ref={form}
        className="bid-edit__parts"
        noValidate
        autoComplete="off"
        // The focus stays on what the save stopped for.
        onMouseDown={(event) => {
          if (tooSoon(stoppedAt.current)) event.preventDefault();
        }}
        onSubmit={(event) => void save(event)}
      >
        <div className="bid-edit__fields">
          <BidFields fields={fields} readOnly={saving || ending} />
        </div>

        <section className="bid-edit__changing" aria-labelledby={titleId}>
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {changingTitle(changes.length)}
          </h2>
          {changes.length > 0 && (
            <dl className="bid-edit__changes">
              {changes.map((change) => (
                <ChangeRow key={change.key} change={change} />
              ))}
            </dl>
          )}
          {warning !== null && !stopped && <WarningBox warning={warning} />}

          {/* Why the save stopped: one box, whatever it stopped for. It takes
              the focus, so a new warning is inside it, and in its name. */}
          {(conflicts.length > 0 || stopped) && (
            <div
              ref={notice}
              tabIndex={-1}
              role="group"
              aria-labelledby={stopped ? `${saysId} ${warningId}` : saysId}
              className="bid-edit__moved"
            >
              <div id={saysId}>
                <Notice variant="warning">
                  {conflicts.length > 0 ? conflictWords(conflicts, stopped) : MOVED_ON}
                </Notice>
              </div>
              {conflicts.length > 0 && (
                <div className="bid-edit__buttons">
                  {conflicts.map((conflict) => (
                    <Button key={conflict.key} disabled={saving} onClick={() => keep(conflict.key)}>
                      {keepTheirs(conflict)}
                    </Button>
                  ))}
                </div>
              )}
              {stopped && <WarningBox id={warningId} warning={warning} />}
            </div>
          )}
          {failure !== null && (
            <Notice variant="failed" alert>
              {failure}
            </Notice>
          )}

          <div className="bid-edit__buttons">
            <Button
              type="submit"
              variant="primary"
              busy={saving}
              busyLabel={SAVING}
              disabled={ending}
            >
              {changes.length > 1 ? SAVE_MANY : SAVE}
            </Button>
            <Link to={`/tenders/${bid.id}`} className={buttonClassName("text")}>
              {LEAVE_IT}
            </Link>
          </div>
        </section>
      </form>

      {known.status === "created" && (
        <FinishBid
          bid={known}
          unsaved={unsaved}
          disabled={saving}
          onBusy={setEnding}
          onRead={setFound}
        />
      )}
    </>
  );
}

// One detail: the old value struck through, the new one large. A line through
// words is not read out, so each has a word of its own for a screen reader.
function ChangeRow({ change }: { change: Change }) {
  const { key, was, now } = change;
  const note = changeNote(change);
  return (
    <div className="bid-edit__change">
      <dt>{DETAIL_LABEL[key]}</dt>
      <dd className="bid-edit__was">
        <span className="visually-hidden">Was </span>
        {was === null ? detailText(key, was) : <s>{detailText(key, was)}</s>}
      </dd>
      <dd className="bid-edit__now">
        <span className="visually-hidden">Now </span>
        {detailText(key, now)}
      </dd>
      {note !== null && <dd className="bid-edit__note">{note}</dd>}
    </div>
  );
}

function WarningBox({ warning, id }: { warning: Warning; id?: string }) {
  const { title, words } = warningWords(warning);
  return (
    <div id={id} className="bid-edit__warning">
      <h3>{title}</h3>
      <p>{words}</p>
    </div>
  );
}
