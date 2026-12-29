import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { buttonClassName } from "../components/ui/buttonClassName";
import { DownIcon } from "../components/ui/icons";
import { useDisclosure } from "../components/ui/useDisclosure";
import type { HeldStillHandlers } from "../hooks/useHeldStill";
import type { ListPlace } from "./useListPlace";
import "./JumpTo.css";

// "Jump to": the sections of a long list as they are headed now, and "Did
// TenderOS miss anything?" after them. Choosing one moves the page to it at
// once and puts focus on its heading.
//
// How it opens and closes is useDisclosure.ts, as the account menu's panel.
// What is its own is its height: what is left between its button and the finish
// bar.

export interface JumpLine {
  // The heading it goes to.
  id: string;
  words: string;
  // Null for what is under the list and is not a part of it.
  count: number | null;
}

interface JumpToProps {
  lines: readonly JumpLine[];
  clearFrom: ListPlace["clearFrom"];
  onJump: (id: string) => void;
  // The panel would not fit where the page stands, so the page has to move.
  onNoRoom: () => void;
  // After a press that moved the page, the panel's own opening too.
  held: HeldStillHandlers;
}

const LINE = 44;
// Under it, and what its own edges take.
const SPARE = 16;
const EDGES = 14;
const GAP = 8;

const finishBar = () =>
  parseFloat(document.documentElement.style.getPropertyValue("--finish-bar-height")) || 0;

export function JumpTo({ lines, clearFrom, onJump, onNoRoom, held }: JumpToProps) {
  const { open, setOpen, button, wholeProps, buttonProps, panelId } = useDisclosure();
  const [now, setNow] = useState<{ foot: number; here: string | null }>({ foot: 0, here: null });

  useLayoutEffect(() => {
    if (!open) return;
    const foot = () => button.current!.getBoundingClientRect().bottom;
    const measure = () => {
      const from = clearFrom() + 1;
      // The last heading that is at the row's foot, or has gone under it.
      const here = lines
        .filter(({ id }) => {
          const heading = document.getElementById(id);
          return heading !== null && heading.getBoundingClientRect().top <= from;
        })
        .at(-1);
      setNow((before) => {
        const next = { foot: foot(), here: here?.id ?? null };
        return before.foot === next.foot && before.here === next.here ? before : next;
      });
    };
    const left = window.innerHeight - finishBar() - foot() - GAP - SPARE - EDGES;
    if (left < Math.min(4, lines.length) * LINE) onNoRoom();
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
    // Measured as it opens; the page does not move under it for another list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function choose(id: string) {
    // It lies over what is measured next, and its own focus would go with it.
    flushSync(() => setOpen(false));
    onJump(id);
  }

  return (
    <div className="jump-to" {...wholeProps}>
      <button {...buttonProps} className={buttonClassName("secondary", "jump-to__button")}>
        Jump to
        <DownIcon />
      </button>
      {open && (
        <div
          id={panelId}
          className="jump-to__panel"
          {...held}
          style={{
            maxHeight: `calc(100dvh - var(--finish-bar-height, 0px) - ${now.foot + GAP + SPARE}px)`,
          }}
        >
          {/* "list" said again: Safari drops it from a list with no markers. */}
          <ul role="list">
            {lines.map(({ id, words, count }) => (
              <li key={id} className={count === null ? "jump-to__apart" : undefined}>
                <button
                  type="button"
                  className="jump-to__line"
                  aria-current={now.here === id ? "true" : undefined}
                  onClick={() => choose(id)}
                >
                  <span>{words}</span>
                  {count !== null && (
                    <>
                      {" "}
                      <span className="jump-to__count">{count}</span>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
