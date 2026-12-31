import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentResponse, RequirementDetailResponse } from "../api/client";
import { VIEW, place, requirement } from "../requirements/testRequirements";
import { SourcePaper } from "./SourcePaper";

// The page beside the list: which place is on it, which line is in the band,
// and what is said when the file or the reader has changed. How the line is
// found has its own test (documents/citedLine.test.ts).

afterEach(cleanup);

const WORDS = "The bidder shall have completed three similar works in the last seven years.";
const TWO =
  "4.1 The bidder shall be a company registered in India with a valid GST number.\n4.2 The bidder shall have completed two similar works in the last seven years.";

const paper = (
  over: Partial<RequirementDetailResponse> = {},
  more: Partial<Parameters<typeof SourcePaper>[0]> = {},
) => {
  const one = requirement("EXP-002", { requirement_text: WORDS, ...over });
  return render(
    <SourcePaper
      one={one}
      detail={{ one, at: 0 }}
      failed={false}
      onAgain={async () => {}}
      docs={null}
      view={VIEW}
      {...more}
    />,
  );
};
const mark = () => document.querySelector("mark")?.textContent ?? null;
const figure = () => screen.getByRole("figure");

describe("the line in the band", () => {
  it("is the clause it came from, though the number differs", () => {
    paper({ citations: [place({ text: TWO })] });
    expect(mark()).toMatch(/completed two similar works in the last seven years\.$/);
    expect(mark()).not.toContain("registered");
  });

  it("is none when no line is clearly the one, and nothing is said of it", () => {
    paper({ citations: [place({ text: "Schedule of prices.\nSite visit on Monday." })] });
    expect(mark()).toBeNull();
    expect(figure()).toHaveTextContent("Schedule of prices.");
  });

  it("follows the wording as it is now", () => {
    const { rerender } = paper({ citations: [place({ text: TWO })] });
    const one = requirement("EXP-002", {
      requirement_text: "The bidder must be a company registered in India with a GST number.",
      citations: [place({ text: TWO })],
    });
    rerender(
      <SourcePaper
        one={one}
        detail={{ one, at: 0 }}
        failed={false}
        onAgain={async () => {}}
        docs={null}
      />,
    );
    expect(mark()).toContain("registered in India");
  });
});

describe("the place", () => {
  it("is the first, and the others are a press away, in both directions", async () => {
    paper({
      citations: [
        place({ text: TWO }),
        place({
          chunk_id: "c2",
          document_filename: "Corrigendum_1.pdf",
          document_kind: "amendment",
          page_num: 2,
          page_count: 4,
          text: "Three similar works in the last seven years shall have been completed by the bidder.",
        }),
      ],
    });
    expect(figure()).toHaveAccessibleName("tender.pdf, p. 17 of 212");
    await userEvent.click(screen.getByRole("button", { name: "Corrigendum 1, p. 2" }));
    expect(figure()).toHaveAccessibleName("Corrigendum_1.pdf, p. 2 of 4");
    expect(mark()).toContain("Three similar works");
    await userEvent.click(screen.getByRole("button", { name: "p. 17" }));
    expect(figure()).toHaveAccessibleName("tender.pdf, p. 17 of 212");
  });

  it("has its clause's heading over the words, but not twice for a Word file", () => {
    paper({ citations: [place({ text: TWO, heading_path: ["4", "4.2 Experience"] })] });
    expect(document.querySelector(".paper-figure__heading")).toHaveTextContent("4.2 Experience");
    cleanup();
    paper({
      citations: [place({ page_num: null, page_count: null, heading_path: ["Form 2"], text: TWO })],
    });
    expect(document.querySelector(".paper-figure__heading")).toBeNull();
    expect(figure()).toHaveTextContent("Form 2");
  });

  it("is withheld from a role that may not read it: no words, no line, no button", () => {
    paper({
      citations: [place({ text: null, text_withheld: true, text_restricted_to: "pricing" })],
    });
    expect(figure()).toHaveTextContent("Only pricing roles can read this text.");
    expect(mark()).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is nothing for a requirement with no place", () => {
    expect(paper({ citations: [] }).container).toBeEmptyDOMElement();
  });
});

describe("a file that was replaced", () => {
  const old = place({ document_superseded: true, document_id: "old", page_num: 4, text: TWO });
  const docs = [
    {
      id: "new",
      supersedes_document_id: "old",
      filename: "tender v2.pdf",
      created_at: "2026-12-20T05:00:00Z",
    } as DocumentResponse,
  ];
  it("says when, keeps the old page's line, and offers both", () => {
    paper({ citations: [old] }, { docs });
    expect(figure()).toHaveTextContent(
      "This is the old version. A newer one took its place on 20 Dec.",
    );
    expect(mark()).toContain("two similar works");
    expect(screen.getAllByRole("button").map((one) => one.textContent)).toEqual([
      "Open p. 4 of the old version",
      "Open the new version",
    ]);
  });

  it("stands without the list of files", () => {
    paper({ citations: [old] });
    expect(figure()).toHaveTextContent("This file has been replaced by a newer version.");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("before the page is here", () => {
  it("is busy, and after a failure says so and reads again on a press", async () => {
    const onAgain = vi.fn(async () => {});
    const { container } = paper({}, { detail: null });
    expect(container.querySelector("[aria-busy=true]")).not.toBeNull();
    cleanup();
    paper({}, { detail: null, failed: true, onAgain });
    expect(screen.getByRole("alert")).toHaveTextContent("The page could not be read.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onAgain).toHaveBeenCalledOnce();
  });
});
