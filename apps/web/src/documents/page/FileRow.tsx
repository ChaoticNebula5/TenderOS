import type { ReactNode } from "react";
import type { DocumentResponse } from "../../api/client";
import { BreakAfterUnderscores } from "../../components/BreakAfterUnderscores";
import { LockIcon } from "../../components/ui/icons";
import { Pill } from "../../components/ui/Pill";
import { FileBlock } from "./FileBlock";
import {
  NOT_PRICED,
  NOT_THE_TENDER,
  detailWords,
  hasProblem,
  isUnread,
  sheetsBehind,
} from "./fileWords";
import type { FileState } from "./fileWords";
import { Held } from "./Held";
import { OpenFile } from "./OpenFile";
import { askKindId, changeId, nameId } from "./rowIds";
import type { PageFile } from "./versions";
import "./FileRow.css";

// One file of the bid: the block of paper, its name, what it is and who brought
// it, where it stands, and Change. Whatever Change opens is this row's child,
// under it: the choices, or one question (FileQuestions, KindQuestion).
//
// It decides nothing: fileWords.ts says where the file stands, and the page
// says who may change it.

interface FileRowProps {
  file: PageFile;
  state: FileState;
  // This person's role may change the file.
  mayChange: boolean;
  // Something of this row is open under it.
  open: boolean;
  onChange: () => void;
  // "Not the tender? Say what it is"; null when there is nothing to ask.
  onSayKind: (() => void) | null;
  // Somebody said that it holds our prices, and everyone can open it: what the
  // row offers to do about that (KeepOffer.tsx).
  offer?: ReactNode;
  // A newer version of it on its way, or one that was not taken.
  coming: ReactNode;
  children?: ReactNode;
}

export function FileRow({
  file,
  state,
  mayChange,
  open,
  onChange,
  onSayKind,
  offer,
  coming,
  children,
}: FileRowProps) {
  const { doc, firstId } = file;
  const name = <BreakAfterUnderscores text={doc.filename} />;
  // A state of two lines or more has nothing empty under it, so the details
  // stay beside it. Under any other they run on (FileRow.css).
  const tall = state.under !== undefined || state.locked === true;
  return (
    <li className="file-row" data-file-row="">
      <FileBlock behind={sheetsBehind(doc)} look={lookOf(doc)} />
      <div className={tall ? "file-row__parts file-row__parts--tall" : "file-row__parts"}>
        <div className="file-row__what">
          {state.locked ? (
            <span className="file-row__name">{name}</span>
          ) : (
            <span className="file-row__name">
              <OpenFile id={nameId(firstId)} documentId={doc.id} filename={doc.filename}>
                {name}
              </OpenFile>
            </span>
          )}
          <span className="file-row__detail">
            <Held words={detailWords(doc)} />
          </span>
          {isUnread(doc) && <span className="file-row__detail">{NOT_PRICED}</span>}
          {onSayKind !== null && (
            <button
              type="button"
              id={askKindId(firstId)}
              className="open-file file-row__ask"
              onClick={onSayKind}
            >
              {NOT_THE_TENDER}
            </button>
          )}
          {offer != null && offer !== false && <div className="file-row__offer">{offer}</div>}
        </div>
        <div className="file-row__state">
          <StateWords state={state} />
          {state.under !== undefined && <span className="file-row__under">{state.under}</span>}
        </div>
        {mayChange && (
          <button
            type="button"
            id={changeId(firstId)}
            className="docs-change file-row__change"
            aria-expanded={open}
            aria-label={`${open ? "Close" : "Change"} ${doc.filename}`}
            onClick={onChange}
          >
            {open ? "Close" : "Change"}
          </button>
        )}
      </div>
      {coming}
      {open && <div className="file-row__panel">{children}</div>}
    </li>
  );
}

function StateWords({ state }: { state: FileState }) {
  if (state.tone === "alarm" || state.tone === "slate") {
    return <Pill tone={state.tone}>{state.words}</Pill>;
  }
  return (
    <span className={state.tone === "ink" ? "file-row__going" : undefined}>
      {state.locked && <LockIcon className="file-row__lock" />}
      {state.words}
    </span>
  );
}

const lookOf = (doc: DocumentResponse) => {
  if (hasProblem(doc)) return "locked";
  return doc.sheet_count != null || /\.xlsx$/i.test(doc.filename) ? "workbook" : "text";
};
