import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cssRule } from "./cssRule";
import { Outcome } from "./Outcome";

afterEach(() => {
  cleanup();
});

const CONFIRMED = {
  title: { plain: "Compliance", italic: "confirmed." },
  by: "Asha Rao finished this review, 16 Dec, 08:25.",
  note: null,
};
const STOPPED = { title: { plain: "This bid is stopped.", italic: null }, by: null, note: null };

describe("Outcome", () => {
  it("has a heading with its last words in italic, in amber", () => {
    render(<Outcome words={CONFIRMED} />);
    const heading = screen.getByRole("heading", { level: 2, name: "Compliance confirmed." });
    expect(heading.querySelector("em")).toHaveTextContent(/^confirmed\.$/);
    expect(cssRule("Outcome.css", ".outcome__title > em")).toBe("color: var(--amber);");
  });

  it("has nothing in italic for a bid that is stopped", () => {
    render(<Outcome words={STOPPED} />);
    expect(screen.getByRole("heading", { name: "This bid is stopped." }).innerHTML).toBe(
      "This bid is stopped.",
    );
  });

  it("takes focus only when the review was decided while the person was on it", () => {
    const { rerender } = render(<Outcome words={CONFIRMED} />);
    expect(document.body).toHaveFocus();
    rerender(<Outcome words={CONFIRMED} takeFocus />);
    expect(screen.getByRole("heading")).toHaveFocus();
  });

  it("says who decided, what happens now, the note, and where to go", () => {
    const note = { label: "Asha Rao's note:", text: "Look at p. 4." };
    const { container } = render(
      <Outcome words={{ ...CONFIRMED, note }} actions={<button>Back to the bid</button>}>
        <p>The team review is ready.</p>
      </Outcome>,
    );
    expect([...container.querySelectorAll("p")].map((one) => one.textContent)).toEqual([
      CONFIRMED.by,
      "The team review is ready.",
      "Asha Rao's note: Look at p. 4.",
    ]);
    expect(screen.getByRole("button")).toHaveTextContent("Back to the bid");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says once who decided when the person's own came too late, with their note", () => {
    const { container } = render(
      <Outcome words={CONFIRMED} late="Asha Rao had already approved it." unsentNote="Wait." />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Asha Rao had already approved it.");
    expect(container).not.toHaveTextContent(CONFIRMED.by);
    expect(container).toHaveTextContent("Your note was not sent: Wait.");
  });

  it("keeps the lines of a note", () => {
    expect(cssRule("Outcome.css", ".outcome__note")).toContain("white-space: pre-wrap;");
  });
});
