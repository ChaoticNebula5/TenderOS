import { useState } from "react";
import { ApiError, apiErrorCode, removeDocument } from "../../api/client";
import type { DocumentResponse } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Question } from "./Question";
import {
  IN_USE,
  NOT_ANSWERED_AT_ALL,
  REMOVE,
  REMOVE_LATER,
  REPLACE,
  inUseSentence,
  notAnswered,
  notRemoved,
  removeSentence,
  removeTitle,
  replaceQuestion,
  replaceSentence,
  usedByOf,
} from "./questionWords";
import type { QuestionFacts } from "./questionWords";
import { isCurrent } from "./versions";
import type { PageFile } from "./versions";

// The three questions about a file that change the bid: put a new one in its
// place, remove it, and what stands in the way of removing it. Each opens in
// the file's own row, or under the title when its button was there.
//
// The words are questionWords.ts. A replacement is sent by the tab's upload
// store, so its question only says yes; a removal is sent from here, because
// the api says what rests on a file only when it is asked to remove it.

export function ReplaceQuestion({
  facts,
  filename,
  asPrices,
  onKeep,
  onReplace,
}: {
  facts: QuestionFacts;
  // The new file's name.
  filename: string;
  // Somebody said that it holds our prices, so it goes as the price workbook.
  asPrices: boolean;
  onKeep: () => void;
  onReplace: () => void;
}) {
  return (
    <Question
      title={replaceQuestion(filename)}
      says={replaceSentence(facts, asPrices)}
      busy={false}
      onLeave={onKeep}
      buttons={
        <>
          <Button data-first="" onClick={onKeep}>
            {REPLACE.keep}
          </Button>
          <Button variant="primary" onClick={onReplace}>
            {REPLACE.go}
          </Button>
        </>
      }
    />
  );
}

interface RemoveQuestionProps {
  facts: QuestionFacts;
  onKeep: () => void;
  // Gone from the bid. The page reads again before it takes the row away.
  onRemoved: () => Promise<void>;
  onInUse: (usedBy: Record<string, number>) => void;
  // The api answered that the file is not as this page has it.
  onChanged: () => void;
  // The press is on its way, or came to nothing: until then a file that leaves
  // the list leaves it by this person's own hand.
  onSending: (going: boolean) => void;
  docsNow: () => Promise<readonly DocumentResponse[] | null>;
}

export function RemoveQuestion({
  facts: factsNow,
  onKeep,
  onRemoved,
  onInUse,
  onChanged,
  onSending,
  docsNow,
}: RemoveQuestionProps) {
  // As it was when the button was pressed: once the file has gone, the version
  // before it stands in the row, and this question is not about that one.
  const [asked, setAsked] = useState<QuestionFacts | null>(null);
  const facts = asked ?? factsNow;
  const { doc } = facts.file;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setAsked(facts);
    onSending(true);
    setBusy(true);
    setError(null);
    try {
      await removeDocument(doc.id);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      const code = apiErrorCode(err);
      if (code === "DOCUMENT_IN_USE") {
        onSending(false);
        onInUse(usedByOf((err as ApiError).body));
        return;
      }
      if (status === null) {
        // Nobody knows whether it went: the bid's files say.
        const docs = await docsNow();
        const there = docs?.some((one) => one.id === doc.id && isCurrent(one));
        if (there === false) {
          await onRemoved();
          return;
        }
        onSending(false);
        setError(docs === null ? NOT_ANSWERED_AT_ALL : notAnswered(false));
      } else {
        onSending(false);
        setError(notRemoved(status, code));
        if (status !== 429 && !(code !== null && REMOVE_LATER.has(code))) onChanged();
      }
      setAsked(null);
      setBusy(false);
      return;
    }
    await onRemoved();
  }

  return (
    <Question
      title={removeTitle(doc.filename)}
      says={removeSentence(facts)}
      tone="alarm"
      busy={busy}
      error={error}
      onLeave={onKeep}
      buttons={
        <>
          <Button data-first="" disabled={busy} onClick={onKeep}>
            {REMOVE.keep}
          </Button>
          <Button
            variant="destructive"
            busy={busy}
            busyLabel={REMOVE.busy}
            onClick={() => void remove()}
          >
            {REMOVE.go}
          </Button>
        </>
      }
    />
  );
}

export function InUseQuestion({
  file,
  usedBy,
  onLeave,
  onReplace,
}: {
  file: PageFile;
  usedBy: Readonly<Record<string, number>>;
  onLeave: () => void;
  // Opens the file chooser, as the row's own "Replace it" does.
  onReplace: () => void;
}) {
  return (
    <Question
      title={IN_USE.title}
      says={inUseSentence(usedBy, file)}
      busy={false}
      onLeave={onLeave}
      buttons={
        <>
          <Button data-first="" onClick={onLeave}>
            {IN_USE.leave}
          </Button>
          <Button variant="primary" onClick={onReplace}>
            {REPLACE.go}
          </Button>
        </>
      }
    />
  );
}
