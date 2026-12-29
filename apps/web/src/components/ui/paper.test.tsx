import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentPlace } from "../../documents/sourceWords";
import type { DocumentOpener } from "../../documents/useOpenDocument";
import { Citation } from "./Citation";
import { cssRule } from "./cssRule";
import { EvidenceSlip } from "./EvidenceSlip";
import { PaperFigure } from "./PaperFigure";
import { expectBusy } from "./testBusy";

// Citation, PaperFigure and EvidenceSlip: what lies on paper.

afterEach(() => {
  cleanup();
});

const RFP: DocumentPlace = {
  document_id: "rfp",
  document_filename: "RFP.pdf",
  page_num: 67,
  page_count: 240,
};
const opener = (more?: Partial<DocumentOpener>): DocumentOpener => ({
  opening: false,
  problem: null,
  open: vi.fn(),
  ...more,
});

describe("Citation", () => {
  it("opens the document, and is busy while it does", async () => {
    const ready = opener();
    const { rerender } = render(<Citation place={RFP} opener={ready} />);
    await userEvent.click(screen.getByRole("button", { name: "Open p. 67 in the document" }));
    expect(ready.open).toHaveBeenCalledOnce();

    rerender(<Citation place={RFP} opener={opener({ opening: true })} />);
    expectBusy(screen.getByRole("button", { name: "Opening..." }));
  });

  it("says why it did not open, aloud, and leaves the button to try again", () => {
    render(<Citation place={RFP} opener={opener({ problem: "This file is no longer here." })} />);
    expect(screen.getByRole("alert")).toHaveTextContent("This file is no longer here.");
    expect(screen.getByRole("button")).toBeEnabled();
  });

  it("with no opener still says what has changed, and is nothing when nothing has", () => {
    const { container, rerender } = render(<Citation place={RFP} opener={null} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<Citation place={{ ...RFP, document_superseded: true }} opener={null} />);
    expect(container).toHaveTextContent("This file has been replaced by a newer version.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("PaperFigure", () => {
  it("quotes the source, and says which file and where", () => {
    render(<PaperFigure place={RFP} text={"One.\nTwo."} opener={opener()} />);
    const figure = screen.getByRole("figure", { name: "RFP.pdf, p. 67 of 240" });
    expect(figure.querySelector("blockquote")!.textContent).toBe("One.\nTwo.");
    expect(figure.querySelector(".paper-figure__source")).toHaveTextContent("RFP.pdf p. 67 of 240");
    // Two figures on a page can have the same button.
    expect(within(figure).getByRole("button")).toHaveAccessibleDescription("RFP.pdf p. 67 of 240");
  });

  it("puts who wrote it first, and the file with the place", () => {
    render(<PaperFigure place={RFP} from="Kaveri Metro" text="One." opener={opener()} />);
    expect(screen.getByRole("figure").querySelector(".paper-figure__source")).toHaveTextContent(
      "Kaveri Metro RFP.pdf · p. 67 of 240",
    );
  });

  it("names a file with no place in it by itself", () => {
    const place = { document_id: "a", document_filename: "Annexure.pdf" };
    render(<PaperFigure place={place} text="One." opener={opener()} />);
    expect(screen.getByRole("figure", { name: "Annexure.pdf" })).toBeInTheDocument();
  });

  // The API refuses the file to the people it keeps the text from.
  it("that is withheld says who can read it, and shows no quote and no button", () => {
    render(
      <PaperFigure
        place={RFP}
        text="Rs 4 crore"
        withheldTo="pricing"
        contactHidden
        opener={opener()}
      />,
    );
    const figure = screen.getByRole("figure");
    expect(figure).toHaveTextContent("Only pricing roles can read this text.");
    expect(figure).not.toHaveTextContent("Rs 4 crore");
    expect(figure).not.toHaveTextContent("Contact details hidden.");
    expect(figure.querySelector("blockquote")).toBeNull();
    expect(within(figure).queryByRole("button")).toBeNull();
  });

  it("says when contact details are hidden, and when there is no text", () => {
    const { rerender } = render(
      <PaperFigure place={RFP} text="Asha" contactHidden opener={opener()} />,
    );
    expect(screen.getByRole("figure")).toHaveTextContent("Contact details hidden.");

    rerender(<PaperFigure place={RFP} text={null} opener={opener()} />);
    expect(screen.getByRole("figure")).toHaveTextContent("No text was recorded.");
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("keeps the document's line breaks, and is smaller in a rail", () => {
    expect(cssRule("PaperFigure.css", ".paper-figure__quote")).toContain("white-space: pre-line;");
    expect(cssRule("PaperFigure.css", ".paper-figure__quote")).toContain(
      "font-size: var(--text-quote-lg);",
    );
    expect(cssRule("PaperFigure.css", ".paper-figure--rail .paper-figure__quote")).toContain(
      "font-size: var(--text-quote);",
    );
    render(<PaperFigure place={RFP} text="One." size="rail" opener={opener()} />);
    expect(screen.getByRole("figure")).toHaveClass("paper-figure--rail");
  });

  it("puts the cited line in the band, in the paper's own ink, and changes no word", () => {
    const text = "Clause 4.\nTwo similar works.\nClause 5.";
    render(
      <PaperFigure
        place={RFP}
        heading="4.2 Experience"
        text={text}
        cited={{ start: 10, end: 28 }}
        opener={opener()}
      />,
    );
    const quote = screen.getByRole("figure").querySelector("blockquote")!;
    expect(quote.textContent).toBe(text);
    expect(quote.querySelector("mark")).toHaveTextContent("Two similar works.");
    expect(screen.getByText("4.2 Experience")).toBeInTheDocument();
    expect(cssRule("PaperFigure.css", ".paper-figure__cited")).toContain("color: var(--paper-ink)");
    expect(cssRule("PaperFigure.css", ".paper-figure__cited")).toContain(
      "background: var(--cited)",
    );
  });

  it("marks nothing, and has no heading, for a role that may not read it", () => {
    render(
      <PaperFigure
        place={RFP}
        heading="4.2 Rs 4 crore"
        text="Rs 4 crore"
        cited={{ start: 0, end: 4 }}
        withheldTo="pricing"
        opener={opener()}
      />,
    );
    expect(screen.getByRole("figure").querySelector("mark")).toBeNull();
    expect(screen.getByRole("figure")).not.toHaveTextContent("crore");
  });

  it("offers the other places it was read from", async () => {
    const onShow = vi.fn();
    const also = [{ id: "c2", words: "Corrigendum 1, p. 2", onShow }];
    render(<PaperFigure place={RFP} text="One." also={also} opener={opener()} />);
    expect(screen.getByRole("figure")).toHaveTextContent("Also here:");
    await userEvent.click(screen.getByRole("button", { name: "Corrigendum 1, p. 2" }));
    expect(onShow).toHaveBeenCalledOnce();
  });

  it("of an old version says so, and opens either", async () => {
    const old = opener();
    const now = opener();
    const place = { ...RFP, document_superseded: true };
    const { rerender } = render(
      <PaperFigure
        place={place}
        text="One."
        newer={{ filename: "RFP v2.pdf", when: "on 21 Dec", opener: now }}
        opener={old}
      />,
    );
    const figure = screen.getByRole("figure");
    expect(figure).toHaveTextContent(
      "This is the old version. A newer one took its place on 21 Dec.",
    );
    // Said once, not in the short words as well.
    expect(figure).not.toHaveTextContent("has been replaced by a newer version");
    await userEvent.click(screen.getByRole("button", { name: "Open p. 67 of the old version" }));
    expect(old.open).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Open the new version" }));
    expect(now.open).toHaveBeenCalledOnce();

    rerender(
      <PaperFigure
        place={place}
        text="One."
        newer={{ filename: "RFP v2.pdf", when: null, opener: opener({ problem: "It is gone." }) }}
        opener={opener()}
      />,
    );
    expect(figure).toHaveTextContent("A newer one took its place.");
    expect(screen.getByRole("alert")).toHaveTextContent("It is gone.");
  });
});

describe("EvidenceSlip", () => {
  const VALID = { tone: "ready", label: "Valid" } as const;
  const project = { client_name: "KMRC", start_date: "2021-04-01", end_date: "2023-03-31" };

  it("opens by its title, and says the rest as text", async () => {
    const ready = opener();
    const { container } = render(
      <EvidenceSlip
        title="Metro line 4"
        excerpt="Completed in March 2023."
        place={RFP}
        project={project}
        state={VALID}
        opener={ready}
      />,
    );
    const open = screen.getByRole("button", { name: "Open Metro line 4" });
    expect(open).toHaveAccessibleDescription("RFP.pdf · p. 67 of 240 · KMRC, 2021 to 2023");
    await userEvent.click(open);
    expect(ready.open).toHaveBeenCalledOnce();

    expect(container.querySelector(".slip__excerpt")!.textContent).toBe(
      "“Completed in March 2023.”",
    );
    expect(container.querySelector(".slip__state")).toHaveTextContent("Valid");
    expect(container.querySelector(".slip__page")).toHaveAttribute("aria-hidden", "true");
  });

  // Its words stay, or the title would change under the reader.
  it("keeps its title while it opens, and says it is opening", () => {
    render(
      <EvidenceSlip
        title="Metro line 4"
        excerpt="Done."
        place={RFP}
        state={VALID}
        opener={opener({ opening: true })}
      />,
    );
    const open = screen.getByRole("button", { name: "Open Metro line 4" });
    expectBusy(open);
    expect(open).toHaveAccessibleDescription("RFP.pdf · p. 67 of 240 · Opening...");
  });

  it("says why it did not open, and what has become of the file", () => {
    render(
      <EvidenceSlip
        title="Metro line 4"
        excerpt="Done."
        place={{ ...RFP, document_superseded: true }}
        state={VALID}
        opener={opener({ problem: "Only pricing roles can open this file." })}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Only pricing roles can open this file.");
    expect(screen.getByText("This file has been replaced by a newer version.")).toBeVisible();
  });

  it.each([
    ["no document", null, null],
    ["text this role may not read", RFP, "pricing"],
  ] as const)("with %s has a title and no button", (_name, place, withheldTo) => {
    const { container } = render(
      <EvidenceSlip
        title="Metro line 4"
        excerpt="Secret."
        place={place}
        withheldTo={withheldTo}
        contactHidden
        state={VALID}
        opener={opener()}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector(".slip__title")).toHaveTextContent("Metro line 4");
    if (withheldTo === null) {
      expect(container).toHaveTextContent("“Secret.”");
      expect(container).toHaveTextContent("Contact details hidden.");
    } else {
      expect(container).not.toHaveTextContent("Secret.");
      expect(container).toHaveTextContent("Only pricing roles can read this text.");
      expect(container).not.toHaveTextContent("Contact details hidden.");
    }
  });

  it("with no excerpt says so, and is not a quote", () => {
    const { container } = render(
      <EvidenceSlip title="Letter" excerpt={null} place={RFP} state={VALID} opener={opener()} />,
    );
    expect(container).toHaveTextContent("No excerpt was recorded.");
    expect(container.querySelector(".slip__excerpt")).toBeNull();
  });

  it.each([
    ["ready", "amber"],
    ["warning", "slate"],
    ["failed", "alarm"],
    ["neutral", "neutral"],
  ] as const)("shows a state that is %s in its paper colour", (tone, colour) => {
    const { container } = render(
      <EvidenceSlip
        title="Letter"
        excerpt="One."
        place={RFP}
        state={{ tone, label: "State" }}
        opener={opener()}
      />,
    );
    expect(container.querySelector(".slip__state")).toHaveClass(`slip__state--${colour}`);
    const token = colour === "neutral" ? "--paper-2" : `--paper-${colour}`;
    expect(cssRule("EvidenceSlip.css", `.slip__state--${colour}`)).toBe(`color: var(${token});`);
  });

  it("is pressed anywhere on it", () => {
    expect(cssRule("EvidenceSlip.css", ".slip")).toContain("position: relative;");
    expect(cssRule("EvidenceSlip.css", ".slip__open::after")).toBe(
      'position: absolute; inset: 0; content: "";',
    );
  });
});

describe("the ground under them", () => {
  it("is paper, and its focus ring is paper's amber", () => {
    expect(cssRule("Paper.css", ".paper")).toContain("background: var(--paper);");
    expect(cssRule("Paper.css", ".paper :focus-visible")).toBe(
      "outline-color: var(--paper-amber);",
    );
  });
});

describe("an excerpt", () => {
  // Its quotation marks and its paper say it is quoted, in every script.
  it("stands upright, and the browser slants nothing of its own accord", () => {
    expect(cssRule("EvidenceSlip.css", ".slip__excerpt")).toContain(
      "font-family: var(--font-serif);",
    );
    expect(cssRule("EvidenceSlip.css", ".slip__excerpt")).not.toContain("font-style");
    expect(cssRule("../../index.css", "html")).toContain("font-synthesis-style: none;");
  });
});
