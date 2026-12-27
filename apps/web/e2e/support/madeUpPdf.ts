// PDFs written out in the test that uses them, so that what a file holds can be
// read beside what the page says of it. Every page says that the file is made
// up. No library: a page is a few lines of Helvetica, which the api's parser
// reads back line for line.

export const MADE_UP = "This file is made up for a test of TenderOS. It is no real tender.";

// A paper the fake model is to put on the bid's list of what to send
// (fake_fallbacks.py, _requirement_extraction_fallback). It names the chunk the
// line stands in, so the page it is on is what "asked for on p. N" must say.
export const paperLine = (need: "required" | "optional", name: string) =>
  `Fake model paper, ${need}: ${name}`;

type Upload = { name: string; mimeType: string; buffer: Buffer };

const escaped = (line: string) => line.replace(/[\\()]/g, "\\$&");

export function madeUpPdf(name: string, pages: readonly (readonly string[])[]): Upload {
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, lines] of pages.entries()) {
    const words = [MADE_UP, ...lines].map((line) => `(${escaped(line)}) Tj T*`).join("\n");
    const text = `BT /F1 11 Tf 18 TL 56 780 Td\n${words}\nET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    );
  }

  let file = "%PDF-1.4\n";
  const starts: number[] = [];
  for (const [i, object] of objects.entries()) {
    starts.push(file.length);
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const table = file.length;
  const rows = starts.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  // Plain ASCII only, so a character is a byte and the places above are right.
  if (/[^\n\x20-\x7e]/.test(file)) throw new Error(`${name} has a character outside ASCII`);
  return { name, mimeType: "application/pdf", buffer: Buffer.from(file, "latin1") };
}
