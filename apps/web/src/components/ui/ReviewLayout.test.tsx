import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReviewLayout } from "./ReviewLayout";

// Where its parts are at each width is checked in a browser (e2e/kit.spec.ts).

afterEach(() => {
  cleanup();
});

describe("ReviewLayout", () => {
  it("has the queue, the work and the rail in that order, the sides named", () => {
    const { container } = render(
      <ReviewLayout queue="Queue" queueLabel="Items" rail="Rail" railLabel="Your decision">
        Work
      </ReviewLayout>,
    );
    const layout = container.firstElementChild!;
    expect(layout).toHaveClass("review", "review--queue", "review--rail");
    expect([...layout.children].map((part) => part.textContent)).toEqual(["Queue", "Work", "Rail"]);
    expect(screen.getByRole("complementary", { name: "Items" })).toHaveTextContent("Queue");
    expect(screen.getByRole("complementary", { name: "Your decision" })).toHaveTextContent("Rail");
  });

  it("leaves out a side it is not given, and its column", () => {
    const { container, rerender } = render(<ReviewLayout rail="Rail">Work</ReviewLayout>);
    expect(container.firstElementChild!.className).toBe("review review--rail");
    expect(container.querySelector(".review__queue")).toBeNull();

    rerender(<ReviewLayout queue="Queue">Work</ReviewLayout>);
    expect(container.firstElementChild!.className).toBe("review review--queue");
    expect(container.querySelector(".review__rail")).toBeNull();
  });
});
