import { useEffect, useId, useRef } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { ClearIcon, SearchIcon } from "../components/ui/icons";
import { useStickyEdge } from "../components/ui/useStickyEdge";
import { useAnnounce } from "../shell/announce";
import type { LinePart, Way } from "./findWords";
import "./FindRow.css";

// The search over a long list, with "Jump to" beside it (`children`). The row
// stays at the top of the window while the list scrolls under it.
//
// The line under the box says what can be typed, and scrolls away; once
// something is typed it says what was found, and stays with the row. It is put
// into the row and taken out of it, and not only moved, because useStickyEdge
// hears a change of size and no other. Both lines are as high, so nothing under
// them moves as typing starts.
//
// What is found is worked out in useFind.ts and said in findWords.ts. Where the
// page then stands is useListPlace.ts's.

// How long after the last letter it is read out, and not at each.
export const SAY_AFTER_MS = 1_000;
const LONGEST = 100;

interface FindRowProps<Chip extends string> {
  row: RefObject<HTMLDivElement | null>;
  box: RefObject<HTMLInputElement | null>;
  typed: string;
  onType: (typed: string) => void;
  onClear: () => void;
  // To the first row found, without opening it.
  onDown: () => void;
  // What can be typed.
  hint: string;
  // What was found; null while nothing is looked for.
  found: { line: readonly LinePart[]; way: Way<Chip> | null; aloud: string } | null;
  onWay: (way: Way<Chip>) => void;
  children: ReactNode;
}

export function FindRow<Chip extends string>({
  row,
  box,
  typed,
  onType,
  onClear,
  onDown,
  hint,
  found,
  onWay,
  children,
}: FindRowProps<Chip>) {
  const id = useId();
  // FindRow.css gives it no room while focus is in it.
  useStickyEdge(row, "--find-row-height", "once left");
  useSaidAfterTyping(typed, found?.aloud ?? null);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // A Hindi keyboard uses these keys itself while it puts a letter together.
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && typed !== "") {
      event.preventDefault();
      onClear();
    } else if ((event.key === "ArrowDown" || event.key === "Enter") && found !== null) {
      event.preventDefault();
      onDown();
    }
  }

  return (
    <>
      <div ref={row} className="find-row">
        <div className="find-row__controls">
          <div className="find-row__box" role="search">
            <label htmlFor={`${id}-box`} className="visually-hidden">
              Find a requirement
            </label>
            <SearchIcon className="find-row__icon" />
            <input
              ref={box}
              id={`${id}-box`}
              type="search"
              className="find-row__input"
              placeholder="Find a requirement"
              aria-describedby={`${id}-line`}
              maxLength={LONGEST}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
              value={typed}
              onChange={(event) => onType(event.target.value)}
              onKeyDown={onKeyDown}
            />
            {typed !== "" && (
              // Not a Tab stop: the keyboard has Escape.
              <button
                type="button"
                tabIndex={-1}
                aria-label="Clear the search"
                className="find-row__clear"
                onClick={onClear}
              >
                <ClearIcon />
              </button>
            )}
          </div>
          {children}
        </div>
        {found !== null && (
          <p id={`${id}-line`} className="find-row__line">
            {found.line.map((part, at) =>
              typeof part === "string" ? (
                <span key={at}>{part}</span>
              ) : "b" in part ? (
                <b key={at}>{part.b}</b>
              ) : (
                <span key={at} className="find-row__cut">
                  {part.cut}
                </span>
              ),
            )}
            {found.way !== null && (
              <>
                <span> </span>
                <button type="button" className="find-row__way" onClick={() => onWay(found.way!)}>
                  {found.way.words}
                </button>
              </>
            )}
          </p>
        )}
      </div>
      {found === null && (
        <p id={`${id}-line`} className="find-row__line find-row__line--rest">
          {hint}
        </p>
      )}
    </>
  );
}

function useSaidAfterTyping(typed: string, aloud: string | null) {
  const announce = useAnnounce();
  const latest = useRef(aloud);
  useEffect(() => {
    latest.current = aloud;
  });
  useEffect(() => {
    if (typed === "") return;
    const timer = setTimeout(() => {
      if (latest.current !== null) announce(latest.current);
    }, SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed, announce]);
}
