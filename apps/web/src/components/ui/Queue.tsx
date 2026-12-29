import { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import type { Ref, RefObject } from "react";
import { nextAfter } from "./nextAfter";
import { StatusIcon } from "./icons";
import { Pill } from "./Pill";
import type { PillTone } from "./Pill";
import { useArrowRows } from "./useArrowRows";
import "./Queue.css";

// The items of a review, and which one is open (DESIGN.md, "Queue").
//
// One Tab stop: the arrow keys move between the rows (useArrowRows.ts), and
// Enter or Space opens one.
//
// Focus never falls to the page. When the focused row goes, the row that takes
// its place gets it. After a decision, made outside the queue, the screen calls
// moveTo() once the server has accepted it.

export interface QueueItem {
  id: string;
  // "R-012", and where it is: "p. 67".
  code: string;
  where?: string | null;
  // At the far end of the first line: "Mandatory".
  note?: string;
  text: string;
  state: { tone: PillTone; label: string };
  // What was done with it, for a screen reader: "Confirmed". It shows a check.
  done?: string;
  // Struck through, and its pill says "Set aside" instead of the state.
  setAside?: boolean;
}

export interface QueueHandle {
  // To the row with this id. At phone width the queue is above the work, so it
  // goes to itemHeading instead, and the reader is not taken back up the page.
  // Null: nothing is left, so to the queue's own heading.
  moveTo: (id: string | null) => void;
}

interface QueueProps {
  ref?: Ref<QueueHandle>;
  // "4 need your judgement". It names the list.
  heading: string;
  items: readonly QueueItem[];
  currentId: string | null;
  onOpen: (id: string) => void;
  // Shown when there are no items.
  emptyWords: string;
  // Three columns, for a queue that is the page's main column.
  wide?: boolean;
  // The open item's heading, beside the queue. It needs tabIndex={-1}.
  itemHeading?: RefObject<HTMLElement | null>;
}

// The width at which the layout puts the queue above the work
// (ReviewLayout.css).
const ONE_COLUMN = "(max-width: 760px)";

export function Queue({
  ref,
  heading,
  items,
  currentId,
  onOpen,
  emptyWords,
  wide = false,
  itemHeading,
}: QueueProps) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const { propsOf, row, focused, forget } = useArrowRows(
    items.map((item) => item.id),
    currentId,
  );
  const before = useRef<readonly string[]>([]);

  const [asked, setAsked] = useState<{ id: string | null } | null>(null);
  useImperativeHandle(ref, () => ({ moveTo: (to) => setAsked({ id: to }) }), []);

  // After the screen has drawn the next item, so that its heading is there.
  useEffect(() => {
    if (asked === null) return;
    const oneColumn = window.matchMedia(ONE_COLUMN).matches;
    const next = asked.id === null ? null : row(asked.id);
    if (asked.id !== null && oneColumn && itemHeading?.current) itemHeading.current.focus();
    else (next ?? title.current)?.focus();
  }, [asked, itemHeading, row]);

  useEffect(() => {
    const ids = items.map((item) => item.id);
    const gone = focused.current;
    if (gone !== null && !ids.includes(gone)) {
      forget();
      // Unless something else has taken focus since.
      if (document.activeElement === document.body) {
        const next = nextAfter(before.current, gone, (one) => ids.includes(one)) ?? ids[0];
        (next === undefined ? title.current : row(next))?.focus();
      }
    }
    before.current = ids;
  }, [items, focused, forget, row]);

  return (
    <div className={wide ? "queue queue--wide" : "queue"}>
      <h2 ref={title} id={`${id}-heading`} className="queue__heading" tabIndex={-1}>
        {heading}
      </h2>
      {items.length === 0 ? (
        <p className="queue__empty">{emptyWords}</p>
      ) : (
        <>
          <ul
            className="queue__list"
            aria-labelledby={`${id}-heading`}
            aria-describedby={`${id}-keys`}
            data-arrow-keys=""
          >
            {items.map((item, index) => (
              <li key={item.id}>
                <button
                  {...propsOf(item.id, index)}
                  type="button"
                  className={item.setAside ? "queue-row queue-row--set-aside" : "queue-row"}
                  aria-current={item.id === currentId || undefined}
                  onClick={() => onOpen(item.id)}
                >
                  {/* The spaces keep the words apart in the row's name. */}
                  <span className="queue-row__top">
                    <span>
                      <b>{item.code}</b>
                      {item.where && ` · ${item.where}`}
                    </span>{" "}
                    {item.note && <span>{item.note}</span>}
                  </span>{" "}
                  <span className="queue-row__text">{item.text}</span>{" "}
                  <span className="queue-row__state">
                    {item.setAside ? (
                      <Pill tone="neutral">Set aside</Pill>
                    ) : (
                      <Pill tone={item.state.tone}>{item.state.label}</Pill>
                    )}
                    {item.done && (
                      <>
                        {" "}
                        <StatusIcon tone="ready" className="queue-row__check" />
                        <span className="visually-hidden">{item.done}</span>
                      </>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p id={`${id}-keys`} hidden>
            Use the arrow keys to move between items.
          </p>
        </>
      )}
    </div>
  );
}
