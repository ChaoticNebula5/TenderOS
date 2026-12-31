import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RequirementDetailResponse } from "../api/client";
import { VIEW, place, requirement } from "../requirements/testRequirements";
import { SourcePaper } from "./SourcePaper";

// The tender's page as one of two sheets: a group by its title, whatever is on
// it. What is on the paper itself is SourcePaper.test.tsx's.

afterEach(cleanup);

const sheet = (
  over: Partial<RequirementDetailResponse> = {},
  more: Partial<Parameters<typeof SourcePaper>[0]> = {},
) => {
  const one = requirement("SEC-001", {
    requirement_text: "Access logs shall be kept for at least 180 days.",
    ...over,
  });
  return render(
    <SourcePaper
      title="They ask"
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
const group = () => screen.getByRole("group", { name: "They ask" });

describe("the sheet 'They ask'", () => {
  it("has its title and the page at the head, and the file with a short button at the foot", () => {
    sheet({ citations: [place({ page_num: 50, document_filename: "Annexure_A.pdf" })] });
    expect(screen.getByRole("heading", { level: 3, name: "They ask" })).toBeInTheDocument();
    expect(group()).toHaveTextContent("p. 50 of 212");
    expect(group()).toHaveTextContent("Annexure_A.pdf");
    const open = within(group()).getByRole("button", { name: "Open p. 50, Annexure_A.pdf" });
    expect(open).toHaveTextContent("Open p. 50");
    // One kind of thing: no figure in the group.
    expect(screen.queryByRole("figure")).toBeNull();
  });

  it("is there while the page is read, so that nothing moves when it comes", () => {
    sheet({}, { detail: null });
    expect(group()).toHaveAttribute("aria-busy", "true");
  });

  it("says that it could not be read, and reads it again on a press", async () => {
    const onAgain = vi.fn(async () => {});
    sheet({}, { detail: null, failed: true, onAgain });
    expect(within(group()).getByRole("alert")).toHaveTextContent("The page could not be read.");
    await userEvent.click(within(group()).getByRole("button", { name: "Try again" }));
    expect(onAgain).toHaveBeenCalledOnce();
  });

  it("is there with no place recorded, for the other sheet lies over it", () => {
    sheet({ citations: [] });
    expect(group()).toHaveTextContent("Where the tender says this was not recorded.");
  });

  it("says who may read a text that is withheld, and offers no file", () => {
    sheet({
      citations: [place({ text: null, text_withheld: true, text_restricted_to: "pricing" })],
    });
    expect(group()).toHaveTextContent("Only pricing roles can read this text.");
    expect(within(group()).queryByRole("button")).toBeNull();
  });
});
