import type { ReactNode } from "react";
import type { SubmissionItemResponse } from "../../api/client";
import { CHECK_AGAIN } from "../../bid/bidWords";
import { restrictedBy } from "../../bid/bidWords";
import { Button } from "../../components/ui/Button";
import type { Actions } from "../../home/bidState";
import { LIST_TITLE, askedFor, itemState, listLine } from "./itemWords";
import type { ListFacts, Mark } from "./itemWords";
import { OpenFile } from "./OpenFile";
import { itemButtonId, itemNameId } from "./rowIds";
import "./SendList.css";

// "What this tender asks you to send": the tender's own list, on a sheet of
// paper, each thing with a box that a person ticks off. The items are the
// tender's words and the state beside each is TenderOS's, as somebody ticks a
// printed list by hand (DESIGN.md, the Paper Rule's second exception).
//
// Everybody sees the same list. Only a person who may tick has the buttons, and
// on a closed bid nobody has. The question a button opens (ItemQuestion.tsx) is
// given by the page, which keeps one open at a time.

interface SendListProps {
  facts: ListFacts;
  // In the page's own order, which keeps still while a person works.
  items: readonly SubmissionItemResponse[];
  mayTick: boolean;
  actions: Actions;
  // The item whose question is open, and the question.
  openId: string | null;
  question: ReactNode;
  onOpen: (item: SubmissionItemResponse) => void;
  onCheckAgain: () => void;
  // Why a question that was open here has closed.
  gone: string | null;
}

export function SendList({
  facts,
  items,
  mayTick,
  actions,
  openId,
  question,
  onOpen,
  onCheckAgain,
  gone,
}: SendListProps) {
  const notRead = facts.items === null;
  // The run writes the list. Until it has, the sheet has its lines and nothing
  // on them.
  const notWritten = facts.items?.length === 0 && facts.read !== true;
  return (
    <section className="send-list" aria-labelledby="send-list-title">
      <h2 id="send-list-title">{LIST_TITLE}</h2>
      <p className="send-list__line">{listLine(facts)}</p>
      {gone !== null && <p className="send-list__gone">{gone}</p>}
      {notRead && (
        <Button variant="text" onClick={onCheckAgain}>
          {CHECK_AGAIN}
        </Button>
      )}
      {notWritten && (
        <div className="send-list__empty" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
      )}
      {items.length > 0 && (
        // "list" said again: Safari drops it from a list with no markers.
        <ul role="list" className="send-list__items">
          {items.map((item) => (
            <Item
              key={item.id}
              item={item}
              facts={facts}
              actions={actions}
              mayTick={mayTick}
              question={item.id === openId ? question : null}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Item({
  item,
  facts,
  actions,
  mayTick,
  question,
  onOpen,
}: {
  item: SubmissionItemResponse;
  facts: ListFacts;
  actions: Actions;
  mayTick: boolean;
  question: ReactNode;
  onOpen: (item: SubmissionItemResponse) => void;
}) {
  const { mark, strong, rest, file, asks, button } = itemState(item, facts.files, facts.closed);
  const place = asks ? (item.location ?? null) : null;
  const asked = askedFor(place);
  // What is settled has its button beside it; what is not has it under its
  // words, where the eye goes next.
  const settled = mark === "done" || mark === "faint";
  const change = mayTick && question === null && (
    <button
      type="button"
      id={itemButtonId(item.id)}
      className={settled ? "docs-change" : "docs-change send-item__have"}
      aria-label={`${button}: ${item.name}`}
      onClick={() => onOpen(item)}
    >
      {button}
    </button>
  );
  return (
    <li className="send-item" data-send-item="">
      <Box mark={mark} />
      <div className="send-item__parts">
        <div className="send-item__head">
          <div className="send-item__what">
            <span id={itemNameId(item.id)} className="send-item__name">
              {item.name}
            </span>
            <span className="send-item__state">
              {strong !== null && (
                <b className={`send-item__strong send-item__strong--${mark}`}>{strong}</b>
              )}
              {rest}
              {file !== null && (
                <>
                  {" · "}
                  {restrictedBy(file, actions) === null ? (
                    <OpenFile documentId={file.id} filename={file.filename}>
                      {file.filename}
                    </OpenFile>
                  ) : (
                    file.filename
                  )}
                </>
              )}
              {place !== null && asked !== null && (
                <>
                  {" · "}
                  <OpenFile
                    documentId={place.document_id}
                    filename={place.document_filename}
                    page={place.page_num}
                    label={
                      asked.includes(place.document_filename)
                        ? undefined
                        : `${asked}, in ${place.document_filename}`
                    }
                  >
                    {asked}
                  </OpenFile>
                </>
              )}
            </span>
          </div>
          {settled && change}
        </div>
        {!settled && change}
        {question !== null && <div className="send-item__question">{question}</div>}
      </div>
    </li>
  );
}

// The box a person would tick on paper. The words beside it say what it means.
function Box({ mark }: { mark: Mark }) {
  return (
    <svg
      className={`send-item__box send-item__box--${mark}`}
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="20" height="20" rx="3.5" />
      {mark === "done" && (
        <path d="M6.6 11.4l3 3 5.8-6.2" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}
