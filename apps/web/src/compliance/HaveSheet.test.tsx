import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ComplianceTraceResponse } from "../api/client";
import { HaveSheet } from "./HaveSheet";
import { READER, answered, openedAgain, proof, rowOf, traceFor, unchecked } from "./testCompliance";
import type { Pair } from "./testCompliance";

// The sheet "You have" as it is drawn: a gap that looks like one, what is wrong
// with a proof before its words, and never a blank that reads as no proof. The
// words themselves are proofWords.test.ts's.

afterEach(cleanup);

const NONE = { title: "You have nothing yet", says: "TenderOS found nothing in your library." };

function sheet(
  pair: Pair,
  trace: ((row: ReturnType<typeof rowOf>) => ComplianceTraceResponse) | null,
  more: Partial<Parameters<typeof HaveSheet>[0]> = {},
) {
  const row = rowOf(pair);
  return render(
    <HaveSheet
      row={row}
      trace={trace?.(row) ?? null}
      failed={false}
      onAgain={async () => {}}
      none={NONE}
      check={null}
      reader={READER}
      {...more}
    />,
  );
}
const have = () => screen.getByRole("group", { name: "You have" });
// Where each stands in the sheet, in the order it is read.
const order = (...words: string[]) => {
  const text = have().textContent!;
  const at = words.map((each) => text.indexOf(each));
  expect(at.every((each) => each >= 0)).toBe(true);
  return [...at].sort((a, b) => a - b).every((each, n) => each === at[n]);
};

describe("a proof", () => {
  it("has its place, its words, what it is and its file", () => {
    sheet(answered("A-1"), (row) => traceFor(row));
    expect(have()).toHaveTextContent("p. 3 of 20");
    expect(have().querySelector("blockquote")).toHaveTextContent(
      "We have run interlocking works on two metro lines since 2019.",
    );
    expect(have()).toHaveTextContent("Signalling capability");
    expect(
      within(have()).getByRole("button", { name: "Open p. 3, Capability_statement.pdf" }),
    ).toBeInTheDocument();
    // No line of a proof is in the band.
    expect(document.querySelector("mark")).toBeNull();
  });

  it("says that it does not count before its words, and not in the same way as one that does", () => {
    const ran = proof({ validity_status: "expired", valid_until: "2026-09-30" });
    sheet(answered("A-1"), (row) => traceFor(row, [ran]));
    expect(order("This ran out on 30 September 2026.", "We have run interlocking")).toBe(true);
    expect(document.querySelector(".proof__not")).toHaveTextContent("This ran out");
    cleanup();
    sheet(answered("A-1"), (row) => traceFor(row, [proof({ document_superseded: true })]));
    expect(order("This file has been replaced by a newer version.", "We have run")).toBe(true);
    expect(document.querySelector(".proof__not")).toBeNull();
    // Once, and not at the foot too.
    expect(have().textContent!.split("has been replaced")).toHaveLength(2);
  });

  it("says who may read one that is withheld, and never leaves a blank", () => {
    const hidden = proof({
      excerpt: null,
      text_withheld: true,
      text_restricted_to: "personal_details",
    });
    sheet(answered("A-1"), (row) => traceFor(row, [hidden]));
    expect(have()).toHaveTextContent("Only the people who see personal details can read this.");
    expect(have()).toHaveTextContent("Signalling capability");
    expect(within(have()).queryByRole("button")).toBeNull();
    expect(screen.queryByText(NONE.title)).toBeNull();
  });

  it("shows the start of a long one, and all of it on a press", async () => {
    const long = `We have run interlocking works. ${"This sentence says a little more of it. ".repeat(30)}The end.`;
    sheet(answered("A-1"), (row) => traceFor(row, [proof({ excerpt: long })]));
    const quote = () => have().querySelector("blockquote")!.textContent!;
    expect(quote().length).toBeLessThanOrEqual(600);
    expect(quote()).toMatch(/\.$/);
    const more = within(have()).getByRole("button", { name: "Show all of it" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(quote()).toBe(long);
    await userEvent.click(within(have()).getByRole("button", { name: "Show less" }));
    expect(quote()).not.toBe(long);
  });
});

describe("several", () => {
  it("each has its own words and its own button", () => {
    const two = [
      proof(),
      proof({
        evidence_link_id: "link-2",
        document_id: "id-2",
        document_filename: "Ravi_Kumar_resume.pdf",
        knowledge_item_title: "Ravi Kumar",
        excerpt: "Twelve years of interlocking.",
        page_num: 2,
      }),
    ];
    sheet(answered("A-1"), (row) => traceFor(row, two));
    expect(have()).toHaveTextContent("2 documents");
    expect(
      within(have())
        .getAllByRole("button")
        .map((one) => one.getAttribute("aria-label")),
    ).toEqual(["Open p. 3, Capability_statement.pdf", "Open p. 2, Ravi_Kumar_resume.pdf"]);
  });

  it("says which answer rests on which, each under a heading", () => {
    const mine = proof({ evidence_link_id: "mine", excerpt: "The old one." });
    const latest = proof({ evidence_link_id: "latest", excerpt: "The new one." });
    sheet(openedAgain("A-1", "fully_compliant"), (row) => traceFor(row, [mine], [latest]));
    expect(screen.getAllByRole("heading", { level: 4 }).map((one) => one.textContent)).toEqual([
      "Your answer rests on this",
      "TenderOS now goes by this",
    ]);
    expect(
      order(
        "Your answer rests on this",
        "The old one.",
        "TenderOS now goes by this",
        "The new one.",
      ),
    ).toBe(true);
  });
});

describe("no proof", () => {
  it("is a group of its own with no sheet, and is not called 'You have'", () => {
    sheet(answered("A-1", "evidence_unavailable"), (row) => traceFor(row, []));
    const gap = screen.getByRole("group", { name: "You have nothing yet" });
    expect(gap).toHaveTextContent(NONE.says);
    expect(gap).toHaveClass("have-none");
    expect(gap).not.toHaveClass("paper");
    expect(screen.queryByRole("group", { name: "You have" })).toBeNull();
  });

  it("has nothing to read for one that was never checked", () => {
    const none = { title: "Not checked yet", says: "Your proof shows here." };
    sheet(unchecked("A-1"), null, { none });
    expect(screen.getByRole("group", { name: "Not checked yet" })).toBeInTheDocument();
    expect(document.querySelector("[aria-busy]")).toBeNull();
  });
});

describe("while it is read, and when it cannot be", () => {
  it("has its place already, and is not a gap", () => {
    sheet(answered("A-1"), null);
    expect(have()).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(NONE.title)).toBeNull();
  });

  it("says that it could not be read, and reads it again on a press", async () => {
    const onAgain = vi.fn(async () => {});
    sheet(answered("A-1"), null, { failed: true, onAgain });
    expect(within(have()).getByRole("alert")).toHaveTextContent("The proof could not be read.");
    await userEvent.click(within(have()).getByRole("button", { name: "Try again" }));
    expect(onAgain).toHaveBeenCalledOnce();
  });
});
