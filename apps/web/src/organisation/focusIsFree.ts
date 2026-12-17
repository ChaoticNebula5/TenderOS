// Whether focus may be moved once something in `part` has ended: it is still in
// there, or it went with the button that was pressed. A person who has moved on
// to something else is left there.
export function focusIsFree(part: Element | null): boolean {
  const at = document.activeElement;
  return at === null || at === document.body || (part?.contains(at) ?? false);
}
