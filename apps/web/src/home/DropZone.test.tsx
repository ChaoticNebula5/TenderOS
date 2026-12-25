import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UploadsContext } from "../uploads/uploadsContext";
import type { Uploads } from "../uploads/uploadsContext";
import type { FileDrag } from "../uploads/useWindowFileDrag";
import { DropZone } from "./DropZone";

// The drop zone's words while waiting and while files are dragged, its two
// ways to choose (the pointer's "browse", the phone's "Choose the tender
// documents"), and what it takes. Which set of words shows is the
// stylesheet's (hover: none); the harness checks it in a browser.

const pdf = new File(["%PDF-1.7"], "rfp.pdf", { type: "application/pdf" });

function renderZone(drag: FileDrag | null = null, onFiles = vi.fn()) {
  const uploads: Uploads = {
    batches: [],
    onCard: new Set(),
    add: vi.fn(),
    replace: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    show: vi.fn(() => () => {}),
    drag,
  };
  const view = render(
    <UploadsContext.Provider value={uploads}>
      <DropZone bidName="Port Trust" onFiles={onFiles} />
    </UploadsContext.Provider>,
  );
  const zone = view.container.querySelector(".drop-zone")!;
  const input = view.container.querySelector<HTMLInputElement>("input[type=file]")!;
  return { ...view, zone, input, onFiles };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the drop zone, waiting", () => {
  it("says where to drop, and the types and limit, from the one constant", () => {
    const { zone } = renderZone();
    expect(zone).toHaveTextContent("Drop the tender documents here");
    // Read exactly: toHaveTextContent would take a non-breaking space for a
    // space, and these three keep "Word (.docx)", "Excel (.xlsx)" and the size
    // from breaking.
    expect(zone.querySelector(".drop-zone__second")?.textContent).toBe(
      "or browse. PDF, Word\u00a0(.docx) or Excel\u00a0(.xlsx), up to 50\u00a0MB each.",
    );
    expect(zone).not.toHaveClass("drop-zone--over");
  });

  it("takes only the three types, several at once", () => {
    const { input } = renderZone();
    expect(input).toHaveAttribute("accept", ".pdf,.docx,.xlsx");
    expect(input.multiple).toBe(true);
  });

  it("opens the file chooser from browse, and from the phone's button", () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    renderZone();
    fireEvent.click(screen.getByRole("button", { name: "browse" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose the tender documents" }));
    expect(click).toHaveBeenCalledTimes(2);
  });

  it("gives the phone the app's secondary button, with no look of its own", () => {
    renderZone();
    const choose = screen.getByRole("button", { name: "Choose the tender documents" });
    expect(choose).toHaveClass("btn btn--secondary", { exact: true });
  });

  it("hands on the files chosen, and takes the same file chosen again", () => {
    const { input, onFiles } = renderZone();
    fireEvent.change(input, { target: { files: [pdf] } });
    expect(onFiles).toHaveBeenCalledWith([pdf]);
    expect(input.value).toBe("");
  });

  it("hands on nothing when the chooser is closed with no file", () => {
    const { input, onFiles } = renderZone();
    fireEvent.change(input, { target: { files: [] } });
    expect(onFiles).not.toHaveBeenCalled();
  });
});

describe("the drop zone, with a note of the page's own", () => {
  const NOTE = "They are sent once the bid is created.";
  const zoneWith = (drag: FileDrag | null) => {
    const uploads: Uploads = {
      batches: [],
      onCard: new Set(),
      add: vi.fn(),
      replace: vi.fn(),
      retry: vi.fn(),
      dismiss: vi.fn(),
      show: vi.fn(() => () => {}),
      drag,
    };
    const view = render(
      <UploadsContext.Provider value={uploads}>
        <DropZone bidName="this bid" onFiles={vi.fn()} note={NOTE} />
      </UploadsContext.Provider>,
    );
    return view.container.querySelector(".drop-zone")!;
  };

  it("says it under the types, for the pointer and the phone alike", () => {
    const zone = zoneWith(null);
    const lines = [...zone.querySelectorAll(".drop-zone__second")];
    expect(lines.at(-1)?.textContent).toBe(NOTE);
    // Neither set of words owns it, so the stylesheet hides it for neither.
    expect(lines.at(-1)).toHaveClass("drop-zone__second", { exact: true });
  });

  it("has no such line unless a page gives one", () => {
    const { zone } = renderZone();
    expect(zone).not.toHaveTextContent(NOTE);
    expect(zone.querySelectorAll(".drop-zone__second")).toHaveLength(2);
  });

  it("leaves it out while files are dragged, when the zone says where the drop goes", () => {
    const zone = zoneWith({ count: 2 });
    expect(zone).not.toHaveTextContent(NOTE);
    expect(zone).toHaveTextContent("Drop to add them to this bid");
  });
});

describe("the drop zone, while files are dragged", () => {
  it("names the bid the drop goes to, and how many files", () => {
    const { zone } = renderZone({ count: 3 });
    expect(zone).toHaveClass("drop-zone--over");
    expect(zone).toHaveTextContent("Drop to add them to Port Trust");
    expect(zone).toHaveTextContent("3 files");
    // The waiting words and buttons are gone for the drag.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("leaves the count out when the browser gives none", () => {
    const { zone } = renderZone({ count: null });
    expect(zone.textContent).toBe("Drop to add them to Port Trust");
  });

  it("takes the files dropped on it, and keeps the browser from opening them", () => {
    const { zone, onFiles } = renderZone({ count: 1 });
    const dataTransfer = { types: ["Files"], files: [pdf], dropEffect: "" };
    // fireEvent answers false when the default was prevented.
    expect(fireEvent.dragOver(zone, { dataTransfer })).toBe(false);
    expect(dataTransfer.dropEffect).toBe("copy");
    expect(fireEvent.drop(zone, { dataTransfer })).toBe(false);
    expect(onFiles).toHaveBeenCalledWith([pdf]);
  });

  it("leaves a drag of text alone", () => {
    const { zone, onFiles } = renderZone({ count: null });
    const dataTransfer = { types: ["text/plain"], files: [] };
    expect(fireEvent.dragOver(zone, { dataTransfer })).toBe(true);
    expect(fireEvent.drop(zone, { dataTransfer })).toBe(true);
    expect(onFiles).not.toHaveBeenCalled();
  });
});

// The Bid page has its own button for the file chooser, and gives the zone
// its first line.
describe("the drop zone, beside a page's own button", () => {
  const BESIDE = "Or drop them here";
  const zoneBeside = (drag: FileDrag | null = null, onFiles = vi.fn()) => {
    const uploads: Uploads = {
      batches: [],
      onCard: new Set(),
      add: vi.fn(),
      replace: vi.fn(),
      retry: vi.fn(),
      dismiss: vi.fn(),
      show: vi.fn(() => () => {}),
      drag,
    };
    const view = render(
      <UploadsContext.Provider value={uploads}>
        <DropZone bidName="Port Trust" onFiles={onFiles} beside={BESIDE} />
      </UploadsContext.Provider>,
    );
    return { zone: view.container.querySelector(".drop-zone")!, onFiles };
  };

  it("says the page's words first, then the types and the limit, and nothing else", () => {
    const { zone } = zoneBeside();
    expect(zone.querySelector(".drop-zone__first")?.textContent).toBe(BESIDE);
    const lines = [...zone.querySelectorAll(".drop-zone__second")];
    expect(lines).toHaveLength(1);
    // Read exactly, for the three non-breaking spaces.
    expect(lines[0].textContent).toBe(
      "PDF, Word\u00a0(.docx) or Excel\u00a0(.xlsx), up to 50\u00a0MB each.",
    );
    expect(zone.textContent).toBe(
      `${BESIDE}PDF, Word\u00a0(.docx) or Excel\u00a0(.xlsx), up to 50\u00a0MB each.`,
    );
    expect(zone).not.toHaveTextContent("Drop the tender documents here");
    expect(zone).not.toHaveClass("drop-zone--over");
  });

  it("has no browse and no button of its own, so the page keeps one way to choose", () => {
    const { zone } = zoneBeside();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "browse" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose the tender documents" })).toBeNull();
    expect(zone).not.toHaveTextContent("browse");
    expect(zone).not.toHaveTextContent("Choose the tender documents");
  });

  it("still takes the files dropped on it, and keeps the browser from opening them", () => {
    const { zone, onFiles } = zoneBeside();
    const dataTransfer = { types: ["Files"], files: [pdf], dropEffect: "" };
    expect(fireEvent.dragOver(zone, { dataTransfer })).toBe(false);
    expect(dataTransfer.dropEffect).toBe("copy");
    expect(fireEvent.drop(zone, { dataTransfer })).toBe(false);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([pdf]);
  });

  it("says where a drop goes while files are dragged, as every zone does", () => {
    const { zone } = zoneBeside({ count: 2 });
    expect(zone).toHaveClass("drop-zone--over");
    expect(zone.textContent).toBe("Drop to add them to Port Trust2 files");
    expect(zone).not.toHaveTextContent(BESIDE);
  });
});
