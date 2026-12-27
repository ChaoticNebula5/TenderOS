import { useEffect, useId, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { flushSync } from "react-dom";
import { ApiError, answerSubmissionItem, apiErrorCode } from "../../api/client";
import type { BidDocumentKind, DocumentResponse, SubmissionItemResponse } from "../../api/client";
import { Button } from "../../components/ui/Button";
import type { Actions } from "../../home/bidState";
import { useAnnounce } from "../../shell/announce";
import { checkFile } from "../../uploads/checkFile";
import { ACCEPT } from "../../uploads/uploadLimit";
import type { UploadFile } from "../../uploads/uploadStore";
import { isFinished } from "../../uploads/uploadWords";
import { isWorkbook } from "./fileWords";
import {
  CHOICE_WORDS,
  FILE_GONE,
  MAYBE_NOT_SAVED,
  NOT_IN_YET,
  PICK_FIRST,
  SHOWN_AT_FIRST,
  WHICH_FILE,
  answerFor,
  changedMeanwhile,
  choiceLine,
  chosenAtFirst,
  fileChoices,
  holdsPrices,
  isMissing,
  itemsSame,
  leaveWords,
  notSavedFor,
  saveWords,
  saysIt,
  showAll,
  wasThereAs,
} from "./itemWords";
import type { Choice } from "./itemWords";
import { KeepToPricing } from "./KeepToPricing";
import { Question } from "./Question";
import { UploadRow } from "./UploadRow";
import { currentOf } from "./versions";
import type { PageFile } from "./versions";
import "./ItemQuestion.css";

// "Which file is it?": how a paper the tender asks for is ticked off. A file of
// ours, a new one, on paper, or not needed; and the way back, "It is still
// missing".
//
// - Nothing is matched behind a person's back. A file added here is chosen when
//   it has arrived, if "Add a file" is still what is chosen, and the person
//   presses "It is in hand".
// - An Excel file is asked about once before it is sent: whether it holds our
//   prices decides who can open it.
// - A save that fails keeps the choice and says why. One whose answer was lost
//   is looked up: if the list says what was sent, it was saved.

interface ItemQuestionProps {
  tenderId: string;
  item: SubmissionItemResponse;
  // The id of the paper's name on the page.
  nameId: string;
  items: readonly SubmissionItemResponse[];
  files: readonly PageFile[];
  actions: Actions;
  organisation: string | null;
  read: boolean | null;
  runKey: string | null;
  signedOff: boolean;
  closed: boolean;
  // The file last added here, on its way or not.
  upload: UploadFile | null;
  // The page may send files: everybody who ticks may (section "Who may").
  onAdd: ((file: File, kind: BidDocumentKind) => void) | null;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  onLeave: () => void;
  onSaved: (item: SubmissionItemResponse) => void;
  // A file of the bid has another kind now. The question stays open.
  onKindSet: (doc: DocumentResponse) => void;
  itemsNow: () => Promise<readonly SubmissionItemResponse[] | null>;
  docsNow: () => Promise<unknown>;
}

const same = (a: Choice | null, b: Choice) =>
  a !== null &&
  a.kind === b.kind &&
  (a.kind !== "file" || a.documentId === (b as { documentId: string }).documentId);

export function ItemQuestion({
  tenderId,
  item,
  nameId,
  items,
  files,
  actions,
  organisation,
  read,
  runKey,
  signedOff,
  closed,
  upload,
  onAdd,
  onRetry,
  onDismiss,
  onLeave,
  onSaved,
  onKindSet,
  itemsNow,
  docsNow,
}: ItemQuestionProps) {
  const id = useId();
  const announce = useAnnounce();
  // The paper as it was when this opened: what a colleague changes since is
  // said, and the choice here stays.
  const [opened] = useState(item);
  // Opened again while its file is still on the way: that is what was chosen.
  const [choice, setChoice] = useState<Choice | null>(() =>
    upload !== null && !isFinished(upload) ? { kind: "add" } : chosenAtFirst(item, files),
  );
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An Excel file waiting for the answer about our prices.
  const [asking, setAsking] = useState<File | null>(null);
  // The file added here, once it is one of the bid's.
  const [added, setAdded] = useState<string | null>(null);

  const chooser = useRef<HTMLInputElement>(null);
  const ninth = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);

  // The upload's own line goes once its file is on the page, so what it became
  // is kept here.
  const became = upload?.documentId ?? null;
  const there = became === null ? null : (currentOf(files, became)?.id ?? null);
  const [chosenFor, setChosenFor] = useState<string | null>(null);
  // How the bid had it already, when that is not what was just said of it.
  // Asked once, as the file arrives: a kind somebody gives it later is no news.
  const [was, setWas] = useState<"open" | "closed" | null>(null);
  if (upload !== null && there !== null && chosenFor !== upload.id) {
    setChosenFor(upload.id);
    const kind = files.find(({ doc }) => doc.id === there)?.doc.doc_type ?? "";
    setWas(wasThereAs(upload.kind, kind));
    setAdded(there);
    if (choice?.kind === "add") {
      setChoice({ kind: "file", documentId: there });
      setError(null);
    }
  }
  const addedDoc = files.find(({ doc }) => doc.id === added)?.doc ?? null;
  const addedName = addedDoc?.filename ?? null;
  const lastSaid = useRef<string | null>(null);
  const isChosen = choice?.kind === "file" && choice.documentId === added;
  // Said while it is still so: the words and the button go once the file is the
  // price workbook, whoever said it.
  const keepable = isChosen && was === "open" && addedDoc?.doc_type !== "pricing_workbook";
  const wasThere =
    addedDoc === null
      ? null
      : keepable
        ? holdsPrices.wasOpen(addedDoc.filename, organisation)
        : isChosen && was === "closed" && addedDoc.doc_type === "pricing_workbook"
          ? holdsPrices.wasClosed(addedDoc.filename)
          : null;
  useEffect(() => {
    if (chosenFor === null || lastSaid.current === chosenFor) return;
    lastSaid.current = chosenFor;
    if (!isChosen || addedName === null) return;
    const chosenWords = `${addedName} is in, and chosen.`;
    announce(wasThere === null ? chosenWords : `${chosenWords} ${wasThere}`);
  }, [chosenFor, isChosen, addedName, wasThere, announce]);

  // The file is being kept to the pricing roles: the choice waits for it.
  const [keeping, setKeeping] = useState(false);
  function kept(doc: DocumentResponse) {
    flushSync(() => {
      setKeeping(false);
      onKindSet(doc);
    });
    announce(holdsPrices.kept(doc.filename));
    // The button has gone with its words. The file is still what is chosen.
    box.current?.querySelector<HTMLElement>("input[type=radio]:checked")?.focus();
  }
  async function notKept(words: string, changed: boolean) {
    setError(words);
    if (changed) await docsNow();
  }

  const offered = fileChoices(item, items, files, added);
  const shown = all ? offered : offered.slice(0, SHOWN_AT_FIRST);
  // A file that has been replaced or removed since is not chosen any more.
  const lost = choice?.kind === "file" && !offered.some(({ doc }) => doc.id === choice.documentId);
  const chosen = lost ? null : choice;
  const going = upload !== null && (!isFinished(upload) || (became !== null && there === null));
  const waits = chosen?.kind === "add" && going;

  function choose(next: Choice) {
    setChoice(next);
    setError(null);
  }

  const firstChoice = () => box.current?.querySelector<HTMLElement>("input[type=radio]")?.focus();

  async function save() {
    if (waits) {
      announce(NOT_IN_YET);
      return;
    }
    const answer = chosen === null ? null : answerFor(chosen);
    if (answer === null) {
      setError(lost ? FILE_GONE : PICK_FIRST);
      if (chosen === null) firstChoice();
      return;
    }
    // The list says it already: nothing to send.
    if (saysIt(item, answer)) {
      onSaved(item);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(await answerSubmissionItem(item.id, answer));
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      const code = apiErrorCode(err);
      if (status === null || status >= 500) {
        const now = (await itemsNow())?.find((one) => one.id === item.id);
        if (now !== undefined && saysIt(now, answer)) {
          onSaved(now);
          return;
        }
        setError(MAYBE_NOT_SAVED);
      } else {
        const words = notSavedFor(status, code);
        setError(words);
        if (words === FILE_GONE) {
          setChoice(null);
          await docsNow();
        }
        if (status === 404) await itemsNow();
      }
      setBusy(false);
    }
  }

  function take(file: File) {
    const refusal = checkFile(file);
    if (refusal !== null) {
      setError(refusal);
      return;
    }
    setError(null);
    if (isWorkbook(file.name)) setAsking(file);
    else onAdd?.(file, "bidder_document");
  }

  // A press on "Add a file" opens the file chooser at once. The keyboard has the
  // button under it: arrow keys move through these choices, and a chooser that
  // opened on the way past would be in the way.
  //
  // A press on the words is two clicks, the label's and the one the browser
  // gives its input: the chooser opens for the first.
  const pressed = useRef(false);
  function pressAdd(event: MouseEvent) {
    if (event.detail === 0 || pressed.current || busy || keeping) return;
    pressed.current = true;
    setTimeout(() => {
      pressed.current = false;
    }, 0);
    chooser.current?.click();
  }

  if (asking !== null) {
    const send = (kind: BidDocumentKind) => {
      onAdd?.(asking, kind);
      setAsking(null);
    };
    return (
      <Question
        key="prices"
        about={nameId}
        title={holdsPrices.question(asking.name)}
        busy={false}
        onLeave={() => setAsking(null)}
        buttons={
          <Button data-first="" variant="text" onClick={() => setAsking(null)}>
            {holdsPrices.leave}
          </Button>
        }
      >
        <div className="item-question__prices">
          <Button
            className="item-question__answer"
            aria-describedby={actions.has("view_pricing") ? undefined : `${id}-cannot`}
            onClick={() => send("pricing_workbook")}
          >
            {holdsPrices.yes}
          </Button>
          {!actions.has("view_pricing") && (
            <p id={`${id}-cannot`} className="item-question__cannot">
              {holdsPrices.cannotOpen}
            </p>
          )}
          <Button className="item-question__answer" onClick={() => send("bidder_document")}>
            {holdsPrices.no(organisation)}
          </Button>
        </div>
      </Question>
    );
  }

  const first = chosen ?? null;
  const radio = (one: Choice, words: string, at: number, extra?: ReactNode) => (
    <label
      key={one.kind === "file" ? one.documentId : one.kind}
      className="docs-choice"
      onClick={one.kind === "add" ? pressAdd : undefined}
    >
      <input
        ref={at === SHOWN_AT_FIRST ? ninth : undefined}
        type="radio"
        name={`${id}-choice`}
        checked={same(chosen, one)}
        disabled={busy || keeping}
        data-first={(first === null ? at === 0 : same(first, one)) ? "" : undefined}
        onChange={() => choose(one)}
      />
      <span className="docs-choice__words">
        {words}
        {extra}
      </span>
    </label>
  );

  const line = choiceLine(chosen, item.mandatory, signedOff);
  return (
    <Question
      key="which"
      about={nameId}
      title={WHICH_FILE}
      busy={busy || keeping}
      error={error}
      onLeave={onLeave}
      buttons={
        <>
          <Button
            variant="primary"
            busy={busy}
            busyLabel="Saving"
            disabled={keeping}
            aria-describedby={waits ? `${id}-held` : undefined}
            onClick={() => void save()}
          >
            {saveWords(chosen)}
          </Button>
          <Button variant="text" disabled={busy || keeping} onClick={onLeave}>
            {leaveWords(item)}
          </Button>
          {waits && (
            <p id={`${id}-held`} className="item-question__held">
              {NOT_IN_YET}
            </p>
          )}
        </>
      }
    >
      {!itemsSame(opened, item) && (
        <p className="item-question__changed" role="status">
          {changedMeanwhile(item, files, closed)}
        </p>
      )}
      <div ref={box} role="radiogroup" aria-label={WHICH_FILE}>
        {shown.map(({ doc, note }, at) =>
          radio(
            { kind: "file", documentId: doc.id },
            doc.filename,
            at,
            note !== null && <span className="docs-choice__note">{note}</span>,
          ),
        )}
        {shown.length < offered.length && (
          <Button
            variant="text"
            className="item-question__all"
            onClick={() => {
              setAll(true);
              // Focus goes to the first of those it brought, once they are there.
              setTimeout(() => ninth.current?.focus(), 0);
            }}
          >
            {showAll(offered.length)}
          </Button>
        )}
        {onAdd !== null && (
          <>
            {radio({ kind: "add" }, CHOICE_WORDS.add, shown.length === 0 ? 0 : -1)}
            {chosen?.kind === "add" && !going && (
              <Button className="item-question__choose" onClick={() => chooser.current?.click()}>
                Choose a file
              </Button>
            )}
            {upload !== null && there === null && (
              <UploadRow file={upload} under ended={null} onRetry={onRetry} onDismiss={onDismiss} />
            )}
          </>
        )}
        {radio({ kind: "paper" }, CHOICE_WORDS.paper, -1)}
        {radio({ kind: "not_needed" }, CHOICE_WORDS.not_needed, -1)}
        {!isMissing(item) && radio({ kind: "missing" }, CHOICE_WORDS.missing, -1)}
      </div>
      {wasThere !== null && <p className="item-question__changed">{wasThere}</p>}
      {keepable && addedDoc !== null && (
        <KeepToPricing
          tenderId={tenderId}
          doc={addedDoc}
          actions={actions}
          organisation={organisation}
          read={read}
          signedOff={signedOff}
          closed={closed}
          runKey={runKey}
          disabled={busy}
          onKeeping={(going) => {
            setKeeping(going);
            if (going) setError(null);
          }}
          onKept={kept}
          onRefused={(words, changed) => void notKept(words, changed)}
        />
      )}
      {line !== null && (
        <p className="item-question__line" aria-live="polite">
          {line}
        </p>
      )}
      <input
        ref={chooser}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file chosen again is a change too.
          event.target.value = "";
          if (file !== undefined) take(file);
        }}
      />
    </Question>
  );
}
