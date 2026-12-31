import { rowId } from "./rowIds";
import type { ListPlace } from "./useListPlace";

// Where focus goes on a page with a list, after something was done to a row. The
// page's own hooks say to what (requirements/useRowWork.ts,
// compliance/useAnswerWork.ts); what goes away by itself is bid/useFocusKept.ts's.

// To the first of these ids that is on the page, else to the title.
export function focusFirst(ids: readonly string[], title: HTMLElement | null) {
  const found = ids.map((id) => document.getElementById(id)).find((one) => one !== null);
  (found ?? title)?.focus();
}

// Before what is under the row is written again, and the button that was pressed
// goes: the row stays where it is on the screen and takes the focus.
export function holdRow(id: string, place: ListPlace) {
  const head = document.getElementById(rowId(id));
  const active = document.activeElement;
  // Not when they have gone on to something else.
  const isHere = head?.closest("li")?.contains(active) || active === document.body;
  if (isHere) head?.focus({ preventScroll: true });
  place.holdRow(id);
}
