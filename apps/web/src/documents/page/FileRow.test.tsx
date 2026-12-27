import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DocumentResponse } from "../../api/client";
import { FileBlock } from "./FileBlock";
import { FileRow } from "./FileRow";
import { fileState } from "./fileWords";
import { EVERYTHING, LOOKS, NOW, doc, failed, filesOf, ours } from "./testDocs";

// How one file's row is laid out: which pieces are held together, when the
// details stay beside the state, and the block of paper. Whether a line really
// breaks is a browser's to say (e2e/documents-page.spec.ts); here is what the
// stylesheet is given to go by.

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function row(file: DocumentResponse, actions = EVERYTHING) {
  const { container } = render(
    <ul>
      <FileRow
        file={filesOf(file)[0]}
        state={fileState(file, { actions, read: true, closed: false, items: [] })}
        mayChange
        open={false}
        onChange={() => {}}
        onSayKind={null}
        coming={null}
      />
    </ul>,
  );
  return container;
}

describe("a file's row", () => {
  it("holds a person's name and a time each in one piece, and nothing else", () => {
    const today = { uploaded_by_name: "Asha Rao", created_at: "2026-12-18T05:10:00Z" };
    const held = [...row(doc("rfp.pdf", today)).querySelectorAll(".held-word")];
    // "IST", because the unit tests run in UTC.
    expect(held.map((one) => one.textContent)).toEqual(["Asha Rao,", "today at 10:40 IST"]);
    expect(screen.getByText(/^The tender · 12 pages/)).toHaveTextContent(
      "The tender · 12 pages · Asha Rao, today at 10:40 IST",
    );
  });

  it("keeps a held piece whole, and lets one wider than the line break", () => {
    const css = readFileSync(resolve("src", "documents", "page", "Held.css"), "utf8");
    expect(css).toMatch(/\.held-word\s*\{[^}]*display: inline-block;[^}]*\}/);
    expect(css).toMatch(/\.held-word\s*\{[^}]*max-width: 100%;[^}]*\}/);
  });

  it("runs its details under the state, but under one that has two lines of its own", () => {
    const tall = (file: DocumentResponse, actions = EVERYTHING) =>
      row(file, actions).querySelector(".file-row__parts--tall") !== null;
    expect(tall(doc("rfp.pdf"))).toBe(false);
    expect(tall(failed("rfp.pdf"))).toBe(false);
    expect(tall(doc("a.pdf", { extraction_state: "partly_read", parts_unread: 3 }))).toBe(true);
    expect(tall(ours("prices.xlsx", { doc_type: "pricing_workbook" }), LOOKS)).toBe(true);
  });

  it("says under a price workbook that is no Excel file that nothing reads it", () => {
    row(ours("prices.pdf", { doc_type: "pricing_workbook" }));
    expect(
      screen.getByText(
        "TenderOS reads prices from Excel (.xlsx) only. Nothing in this file is read or checked.",
      ),
    ).toBeInTheDocument();
  });
});

describe("the block of paper", () => {
  const block = (behind: number, look: "text" | "workbook" | "locked" = "text") => {
    const { container } = render(<FileBlock behind={behind} look={look} />);
    return container.querySelector("svg")!;
  };

  it("is hidden from a screen reader, for the page count stands beside it", () => {
    expect(block(2)).toHaveAttribute("aria-hidden", "true");
  });

  it("has one edge for each sheet behind the first", () => {
    const edges = (behind: number) =>
      block(behind).querySelector(".file-block__edges")?.getAttribute("d")?.split("M").length ?? 1;
    expect([0, 1, 3, 8].map(edges)).toEqual([1, 2, 4, 9]);
  });

  it("stays inside its box with eight sheets", () => {
    const d = block(8).querySelector(".file-block__sheets")!.getAttribute("d")!;
    const numbers = d.match(/[\d.]+/g)!.map(Number);
    // The box is 46 by 50, and the line is drawn on the path's middle.
    expect(Math.max(...numbers)).toBeLessThanOrEqual(49);
  });

  it("has a grid for a workbook, and a padlock and no lines for a file nobody can read", () => {
    expect(block(0, "workbook").querySelector(".file-block__grid")).not.toBeNull();
    const locked = block(3, "locked");
    expect(locked.querySelector(".file-block__lock")).not.toBeNull();
    expect(locked.querySelector(".file-block__edges, .file-block__lines")).toBeNull();
  });
});
