import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cssRule } from "./cssRule";
import { Outcome } from "./Outcome";

afterEach(() => {
  cleanup();
});

const CONFIRMED = {
  title: "The compliance check is confirmed.",
  by: "Asha Rao finished this review, 16 Dec, 08:25.",
  note: null,
};
const STOPPED = { title: "This bid is stopped.", by: null, note: null };

describe("Outcome", () => {
  it.each([CONFIRMED, STOPPED])(
    "says what came of it in words, all one colour: $title",
    (words) => {
      render(<Outcome words={words} />);
      expect(screen.getByRole("heading", { level: 2 }).innerHTML).toBe(words.title);
      expect(cssRule("Outcome.css", ".outcome__title")).not.toContain("color:");
    },
  );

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

  it("says a private note is private on its own, with no label and no space before it", () => {
    const note = { label: null, text: "The reason is private." };
    const { container } = render(<Outcome words={{ ...CONFIRMED, note }} />);
    expect(container.querySelector(".outcome__note")!.innerHTML).toBe("The reason is private.");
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
