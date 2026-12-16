import { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import type { KeyboardEvent, Ref, RefObject } from "react";
import { nextAfter } from "./nextAfter";
import { StatusIcon } from "./icons";
import { Pill } from "./Pill";
import type { PillTone } from "./Pill";
import "./Queue.css";

// The items of a review, and which one is open (DESIGN.md, "Queue").
//
// One Tab stop. Up, Down, Home and End move between the rows, and Enter or
// Space opens one: with a stop for each row, a person would press Tab a hundred
// times to get past a long list. The rows are plain buttons, so a screen
// reader's own keys reach all of them too.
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
  const rows = useRef(new Map<string, HTMLButtonElement>());

  // The row that holds focus, as state for the Tab stop and as a ref for the
  // effect below. React sends no blur for a row it takes away, so the ref still
  // names a row that has gone.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focused = useRef<string | null>(null);
  const before = useRef<readonly string[]>([]);

  const [asked, setAsked] = useState<{ id: string | null } | null>(null);
  useImperativeHandle(ref, () => ({ moveTo: (to) => setAsked({ id: to }) }), []);

  // After the screen has drawn the next item, so that its heading is there.
  useEffect(() => {
    if (asked === null) return;
    const oneColumn = window.matchMedia(ONE_COLUMN).matches;
    const row = asked.id === null ? null : rows.current.get(asked.id);
    if (asked.id !== null && oneColumn && itemHeading?.current) itemHeading.current.focus();
    else (row ?? title.current)?.focus();
  }, [asked, itemHeading]);

  useEffect(() => {
    const ids = items.map((item) => item.id);
    const gone = focused.current;
    if (gone !== null && !ids.includes(gone)) {
      focused.current = null;
      setFocusedId(null);
      // Unless something else has taken focus since.
      if (document.activeElement === document.body) {
        const next = nextAfter(before.current, gone, (one) => ids.includes(one)) ?? ids[0];
        (next === undefined ? title.current : rows.current.get(next))?.focus();
      }
    }
    before.current = ids;
  }, [items]);

  const has = (one: string | null) => items.some((item) => item.id === one);
  const stop = has(focusedId) ? focusedId : has(currentId) ? currentId : items[0]?.id;

  function handleKeyDown(event: KeyboardEvent, index: number) {
    const to = {
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    // Else the page scrolls as well.
    event.preventDefault();
    if (items[to]) rows.current.get(items[to].id)?.focus();
  }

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
                  ref={(row) => {
                    if (row) rows.current.set(item.id, row);
                    return () => {
                      rows.current.delete(item.id);
                    };
                  }}
                  type="button"
                  className={item.setAside ? "queue-row queue-row--set-aside" : "queue-row"}
                  aria-current={item.id === currentId || undefined}
                  tabIndex={item.id === stop ? 0 : -1}
                  onClick={() => onOpen(item.id)}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                  onFocus={() => {
                    focused.current = item.id;
                    setFocusedId(item.id);
                  }}
                  onBlur={() => {
                    focused.current = null;
                    setFocusedId(null);
                  }}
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
