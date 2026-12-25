import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UploadsContext } from "../uploads/uploadsContext";
import type { Uploads } from "../uploads/uploadsContext";
import type { Batch, FileStep } from "../uploads/uploadStore";
import { UploadLine } from "./UploadLine";

// The line under the header: what it says while a bid's files go, the bar for
// all of them, and a file not added, which stays until it is sent or dismissed.

const MB = 1024 * 1024;

function uploadsOf(batches: Batch[], onCard: string[] = []): Uploads {
  return {
    batches,
    onCard: new Set(onCard),
    add: vi.fn(),
    replace: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    show: vi.fn(() => () => {}),
    drag: null,
  };
}

function batch(bidName: string, ...steps: FileStep[]): Batch {
  return {
    tenderId: `t-${bidName}`,
    bidName,
    organizationId: "org-1",
    run: 1,
    files: steps.map((at, i) => ({
      id: `${bidName}-${i + 1}`,
      name: `file ${i + 1}.pdf`,
      size: 10 * MB,
      refusedHere: false,
      at,
      run: 1,
    })),
  };
}

function renderLine(uploads: Uploads | null) {
  return render(
    <UploadsContext.Provider value={uploads}>
      <UploadLine />
    </UploadsContext.Provider>,
  );
}

const line = () => screen.getByRole("region", { name: "Files you are adding" });

afterEach(() => {
  cleanup();
});

describe("the upload line", () => {
  it("draws nothing outside the shell, or with nothing to say", () => {
    const { container, rerender } = renderLine(null);
    expect(container).toBeEmptyDOMElement();
    rerender(
      <UploadsContext.Provider value={uploadsOf([batch("Port Trust", { step: "added" })])}>
        <UploadLine />
      </UploadsContext.Provider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says which file of how many is going where, and the share of it sent", () => {
    renderLine(
      uploadsOf([
        batch(
          "Port Trust",
          { step: "added" },
          { step: "sending", sent: 6.4 * MB, total: 10 * MB },
          { step: "waiting" },
        ),
      ]),
    );
    expect(line()).toHaveTextContent("Sending 2 of 3 to Port Trust · 64%");
    // The bar is for the bid's files together: 16.4 of 30 MB.
    const bar = within(line()).getByRole("progressbar", { name: "Sending to Port Trust" });
    expect(bar).toHaveAttribute("aria-valuenow", "55");
    // Never a live region: the status region says when each file starts and ends.
    expect(line().closest("[aria-live]")).toBeNull();
  });

  it("says the file is being checked once every byte has gone, with no share", () => {
    renderLine(uploadsOf([batch("Port Trust", { step: "checking" })]));
    expect(line()).toHaveTextContent(/^Sending 1 of 1 to Port Trust · checking the file$/);
    expect(line()).not.toHaveTextContent("%");
    // The bar stays full.
    expect(within(line()).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("counts a busy wait down in whole seconds, the words only", () => {
    const { rerender } = renderLine(
      uploadsOf([batch("Port Trust", { step: "busy", seconds: 20 })]),
    );
    expect(line()).toHaveTextContent("again in 20 seconds");
    rerender(
      <UploadsContext.Provider
        value={uploadsOf([batch("Port Trust", { step: "busy", seconds: 1 })])}
      >
        <UploadLine />
      </UploadsContext.Provider>,
    );
    expect(line()).toHaveTextContent("again in 1 second");
    expect(line().closest("[aria-live]")).toBeNull();
  });

  it("leaves out a bid whose card is on the page, sending or not added", () => {
    const port = batch("Port Trust", { step: "sending", sent: 0, total: 10 * MB });
    const canal = batch("Canal", { step: "failed", reason: "Not a PDF.", again: true });
    const { container, rerender } = renderLine(
      uploadsOf([port, canal], [port.tenderId, canal.tenderId]),
    );
    expect(container).toBeEmptyDOMElement();

    // Port Trust's card has gone: its files are back in the line.
    rerender(
      <UploadsContext.Provider value={uploadsOf([port, canal], [canal.tenderId])}>
        <UploadLine />
      </UploadsContext.Provider>,
    );
    expect(line()).toHaveTextContent("Sending 1 of 1 to Port Trust");
    expect(line()).not.toHaveTextContent("Canal");
  });

  it("gives no share while TenderOS is busy, and says when it sends again", () => {
    renderLine(uploadsOf([batch("Port Trust", { step: "busy", seconds: 20 })]));
    expect(line()).toHaveTextContent(
      "TenderOS is busy. Sending 1 of 1 to Port Trust again in 20 seconds",
    );
    expect(line()).not.toHaveTextContent("%");
  });

  it("keeps a file not added, with why, Try again and Dismiss", () => {
    const uploads = uploadsOf([
      batch("Port Trust", { step: "failed", reason: "TenderOS could not take it.", again: true }),
    ]);
    renderLine(uploads);
    expect(line()).toHaveTextContent("Not added file 1.pdf · Port Trust");
    expect(line()).toHaveTextContent("TenderOS could not take it.");

    const again = within(line()).getByRole("button", { name: "Try again" });
    // A screen reader hears which file the button is for.
    expect(again).toHaveAccessibleDescription(/file 1\.pdf · Port Trust/);
    fireEvent.click(again);
    expect(uploads.retry).toHaveBeenCalledWith("Port Trust-1");
    fireEvent.click(within(line()).getByRole("button", { name: "Dismiss" }));
    expect(uploads.dismiss).toHaveBeenCalledWith("Port Trust-1");
  });

  it("offers no Try again when sending again cannot change the answer", () => {
    renderLine(
      uploadsOf([
        batch("Port Trust", { step: "failed", reason: "This file is empty.", again: false }),
      ]),
    );
    expect(within(line()).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(within(line()).getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("keeps a file the browser refused, with Dismiss alone", () => {
    const refused = batch("Port Trust", {
      step: "failed",
      reason: "This file is empty. It was not sent.",
      again: false,
    });
    renderLine(uploadsOf([{ ...refused, files: [{ ...refused.files[0], refusedHere: true }] }]));
    expect(line()).toHaveTextContent("Not added file 1.pdf · Port Trust");
    expect(
      within(line())
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Dismiss"]);
  });

  it("shows a bid's files on their way above another's file not added", () => {
    renderLine(
      uploadsOf([
        batch("Canal", { step: "failed", reason: "Not a PDF.", again: false }),
        batch("Port Trust", { step: "sending", sent: 0, total: 10 * MB }),
      ]),
    );
    const rows = [...line().children].map((row) => row.textContent);
    expect(rows[0]).toMatch(/^Sending 1 of 1 to Port Trust/);
    expect(rows[1]).toMatch(/^Not added file 1\.pdf · Canal/);
  });

  it("has no heading, list or section, which specs look for across the page", () => {
    renderLine(
      uploadsOf([
        batch(
          "Port Trust",
          { step: "sending", sent: 0, total: 10 * MB },
          { step: "failed", reason: "x", again: true },
        ),
      ]),
    );
    expect(line().querySelector("h1, h2, h3, h4, ul, ol, li, section, aside")).toBeNull();
  });
});
