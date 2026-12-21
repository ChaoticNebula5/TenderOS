import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FileStep, UploadFile } from "../uploads/uploadStore";
import { UploadList } from "./UploadList";

// A bid's file lines on Home's card: each step's words, the bar while a file
// goes, and a file not added. The words themselves are uploadWords.test.ts's.

const MB = 1024 * 1024;

const file = (name: string, at: FileStep): UploadFile => ({
  id: `id-${name}`,
  name,
  size: 18.2 * MB,
  refusedHere: false,
  at,
  run: 1,
});

function renderList(files: UploadFile[], onRetry = vi.fn()) {
  render(<UploadList files={files} onRetry={onRetry} />);
  return { lines: screen.getAllByRole("listitem"), onRetry };
}

afterEach(() => {
  cleanup();
});

describe("the file lines", () => {
  it("give each file its name and where it is, in the order given", () => {
    const { lines } = renderList([
      file("volume 1.pdf", { step: "added" }),
      file("volume 2.pdf", { step: "sending", sent: 64, total: 100 }),
      file("schedule.xlsx", { step: "waiting" }),
      file("annexure.pdf", { step: "already" }),
      file("corrigendum.pdf", { step: "checking" }),
    ]);
    expect(lines.map((line) => line.textContent)).toEqual([
      "volume 1.pdfAdded",
      "volume 2.pdf64% of 18.2 MB",
      "schedule.xlsxWaiting",
      "annexure.pdfAlready on this bid",
      "corrigendum.pdfChecking the file",
    ]);
  });

  it("puts a bar under a file only while it is being sent", () => {
    const { lines } = renderList([
      file("volume 1.pdf", { step: "added" }),
      file("volume 2.pdf", { step: "sending", sent: 64, total: 100 }),
      file("corrigendum.pdf", { step: "checking" }),
    ]);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    const bar = within(lines[1]).getByRole("progressbar", { name: "Sending volume 2.pdf" });
    expect(bar).toHaveAttribute("aria-valuenow", "64");
  });

  it("never shows 100% on the bar before the last byte has gone", () => {
    renderList([file("volume 2.pdf", { step: "sending", sent: 999, total: 1000 })]);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "99");
  });

  it("marks a file not added, says why, and offers Try again for it alone", () => {
    const { lines, onRetry } = renderList([
      file("volume 1.pdf", { step: "added" }),
      file("schedule.xlsx", {
        step: "failed",
        reason: "The connection dropped before TenderOS answered.",
        again: true,
      }),
    ]);
    const failed = lines[1];
    expect(failed).toHaveTextContent("Not added schedule.xlsx");
    expect(failed).toHaveTextContent("The connection dropped before TenderOS answered.");
    const again = within(failed).getByRole("button", { name: "Try again" });
    expect(again).toHaveAccessibleDescription("The connection dropped before TenderOS answered.");
    fireEvent.click(again);
    expect(onRetry).toHaveBeenCalledWith("id-schedule.xlsx");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("offers no Try again for a file the browser refused", () => {
    renderList([
      file("notes.txt", { step: "failed", reason: "Only PDF, Word or Excel.", again: false }),
    ]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("listitem")).toHaveTextContent("Only PDF, Word or Excel.");
  });
});
