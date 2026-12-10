// PR 58: a claim's span (ProposalClaimResponse.span_start and span_end,
// FindingClaim's) counts code points into its section's content, as Python
// slices a str. A JavaScript string indexes UTF-16 code units, where a
// character outside the Basic Multilingual Plane (an emoji, some CJK) takes
// two. This turns the server's span into one that text.slice() can use, so
// text.slice(...codePointSpanToUtf16(text, start, end)) is the claim's text.
//
// A span outside the text, or with end before start, is a RangeError: the
// server checks every span against its content before storing it, so a bad
// one means the span and the text are not from the same section row.
export function codePointSpanToUtf16(text: string, start: number, end: number): [number, number] {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    throw new RangeError(`not a span: ${start} to ${end}`);
  }
  let codePoints = 0;
  let offset = 0;
  let utf16Start = 0;
  // for...of walks a string by code point; ch.length is 2 for a character
  // outside the BMP, 1 otherwise.
  for (const ch of text) {
    if (codePoints === start) utf16Start = offset;
    if (codePoints === end) return [utf16Start, offset];
    codePoints += 1;
    offset += ch.length;
  }
  // The span ends at the end of the text (or the text is empty).
  if (codePoints === start) utf16Start = offset;
  if (codePoints === end) return [utf16Start, offset];
  throw new RangeError(`span ${start} to ${end} is past the text's ${codePoints} code points`);
}
