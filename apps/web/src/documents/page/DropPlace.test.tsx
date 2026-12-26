import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UploadsContext } from "../../uploads/uploadsContext";
import type { Uploads } from "../../uploads/uploadsContext";
import type { FileDrag } from "../../uploads/useWindowFileDrag";
import { DropPlace } from "./DropPlace";
import { aFile } from "./testPage";

// The one-line place to drop a file, and the rule it shares with the large box
// (uploads/takesDrop.ts): it says yes to files and to nothing else.

afterEach(cleanup);

function place(drag: FileDrag | null = null, first = false) {
  const onFiles = vi.fn();
  const { container } = render(
    <UploadsContext.Provider value={{ drag } as Uploads}>
      <DropPlace list="ours" first={first} onFiles={onFiles} />
    </UploadsContext.Provider>,
  );
  return { box: container.querySelector<HTMLElement>(".drop-place")!, onFiles };
}

describe("a place to drop a file", () => {
  it("takes the files dropped on it, and says yes while they are over it", () => {
    const { box, onFiles } = place();
    const files = [aFile("a.pdf"), aFile("b.pdf")];
    const over = createEvent.dragOver(box, { dataTransfer: { types: ["Files"], files } });
    fireEvent(box, over);
    expect(over.defaultPrevented).toBe(true);
    const drop = createEvent.drop(box, { dataTransfer: { types: ["Files"], files } });
    fireEvent(box, drop);
    expect(drop.defaultPrevented).toBe(true);
    expect(onFiles).toHaveBeenCalledExactlyOnceWith(files);
  });

  it("leaves dragged words alone", () => {
    const { box, onFiles } = place();
    const drop = createEvent.drop(box, { dataTransfer: { types: ["text/plain"], files: [] } });
    fireEvent(box, drop);
    expect(drop.defaultPrevented).toBe(false);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("takes several from the file chooser, and the same one twice", () => {
    const { box, onFiles } = place();
    const input = box.querySelector("input")!;
    expect(input.multiple).toBe(true);
    const files = [aFile("a.pdf"), aFile("b.pdf")];
    fireEvent.change(input, { target: { files } });
    fireEvent.change(input, { target: { files } });
    expect(onFiles).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("");
  });

  it("has words for an empty list, for one with files, and for files over the window", () => {
    place(null, true);
    expect(screen.getByText("A price workbook, or a signed form?")).toBeInTheDocument();
    cleanup();
    place();
    expect(screen.getByText("A file of ours, like a signed form?")).toBeInTheDocument();
    cleanup();
    const { box } = place({ count: 3 });
    expect(box).toHaveTextContent("Drop here if it is ours.");
    expect(box).toHaveTextContent("3 files");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
