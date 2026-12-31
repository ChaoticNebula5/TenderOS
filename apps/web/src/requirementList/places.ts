import type { RequirementResponse, SourceLocation } from "../api/client";
import { placeInFile } from "../documents/sourceWords";
import { countWord } from "../home/homeWords";

// Where a requirement came from, short enough for the line under its words:
// "p. 17", "Annexure A, p. 4 and two more".

const LONGEST_SHORT_NAME = 24;

// "Annexure_A_technical.pdf" is "Annexure A", "Corrigendum_1.pdf" is
// "Corrigendum 1". The api has the file's name only. A name that does not start
// this way is said whole: a guess at it could be of another file.
export function shortName(filename: string): string {
  const words = filename.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[\s_-]+/g, " ");
  const found =
    /^(annexure|appendix|corrigendum|addendum|amendment|schedule|volume|part)( no\.?)? ([a-z]|\d{1,3}|[ivx]{1,4})\b/i.exec(
      words,
    );
  if (found === null || found[0].length > LONGEST_SHORT_NAME) return filename;
  const [, kind, , which] = found;
  return `${kind[0].toUpperCase()}${kind.slice(1).toLowerCase()} ${which.toUpperCase()}`;
}

// The tender itself is not named: nearly every row is from it.
const isTheTender = (place: SourceLocation) => place.document_kind === "rfp";

// "p. 17", "Annexure A, p. 4", "Annexure B, Form 2 › Declaration".
export function placeWords(place: SourceLocation): string {
  const where =
    place.page_num !== null ? `p. ${place.page_num}` : placeInFile({ ...place, page_count: null });
  if (isTheTender(place) && where !== null) return where;
  return [shortName(place.document_filename), where].filter(Boolean).join(", ");
}

export function whereWords(one: RequirementResponse): string | null {
  const [first, ...others] = one.citations ?? [];
  if (first === undefined) return null;
  const more = others.length === 0 ? "" : ` and ${countWord(others.length)} more`;
  return `${placeWords(first)}${more}`;
}
