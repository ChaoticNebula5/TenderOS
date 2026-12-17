/**
 * The header's links, each with the data-ch index of its chapter: the frame loop marks
 * the one on screen. The first and the last chapter have no link and mark none.
 */
export const NAV: readonly { ch: number; href: string; name: string }[] = [
  { ch: 1, href: "#pack", name: "Analysis" },
  { ch: 2, href: "#match", name: "Eligibility" },
  { ch: 3, href: "#proof", name: "Evidence" },
  { ch: 4, href: "#stress", name: "Impact" },
];

/** Which side the world sits on per chapter: 0 right of the text, 1 left of it. */
export const SIDE: readonly number[] = [0, 1, 0, 1, 0, 1];
