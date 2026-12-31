import { TOO_SOON_MS, tooSoon } from "../bid/tooSoon";

// For half a second nothing on the page takes a press of the mouse or a finger.
//
// useHeldStill.ts holds the part that changed. That is not enough where the part
// gets lower or goes: the second press of a double click lands on whatever was
// behind it, which knows nothing of the first. So the window stops the press
// before anything on the page hears of it.
//
// The keyboard is never held. Its next press goes to where focus is, and a person
// who presses Tab or Enter has seen where that is.

// Enter and Space are clicks too, and no pointer was pressed for those.
const isByKey = (event: MouseEvent) => event.type === "click" && event.detail === 0;

let from: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function stop(event: MouseEvent) {
  if (!tooSoon(from) || isByKey(event)) return;
  // Focus goes as the mouse goes down, and a link is followed by itself.
  event.preventDefault();
  event.stopImmediatePropagation();
}

// The window has one hold, and it counts from the last of them.
export function holdPointer(): void {
  letPointerGo();
  from = performance.now();
  window.addEventListener("mousedown", stop, true);
  window.addEventListener("click", stop, true);
  timer = setTimeout(letPointerGo, TOO_SOON_MS);
}

// By itself once the half second is over. The unit tests share one window, where
// the next page would be held by the last one's (vitest.setup.ts).
export function letPointerGo(): void {
  clearTimeout(timer);
  from = null;
  window.removeEventListener("mousedown", stop, true);
  window.removeEventListener("click", stop, true);
}
