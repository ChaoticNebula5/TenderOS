// The ids of the buttons focus goes back to when a question closes: a file's
// name and its Change, and a paper's own button. A file is known by its first
// version, so the ids are the same after it is replaced.
//
// By id and not by a kept element: the button that opened a question may have
// been drawn again, or have gone, by the time it closes (routes/Documents.tsx).
export const nameId = (firstId: string) => `file-name-${firstId}`;
export const changeId = (firstId: string) => `file-change-${firstId}`;
export const askKindId = (firstId: string) => `file-ask-${firstId}`;
export const itemButtonId = (itemId: string) => `send-item-${itemId}`;
export const itemNameId = (itemId: string) => `send-item-name-${itemId}`;
export const titleButtonId = (kind: string) => `docs-title-${kind}`;
