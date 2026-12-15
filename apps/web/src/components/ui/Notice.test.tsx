import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cssRule } from "./cssRule";
import { Notice } from "./Notice";

afterEach(() => {
  cleanup();
});

describe("Notice", () => {
  it.each([
    ["failed", "--alarm-soft", "--alarm"],
    ["warning", "--slate-soft", "--slate"],
    ["done", "--amber-soft", "--amber"],
    ["info", "--sunk", "--ink-2"],
  ] as const)("%s has its own ground and icon colour", (variant, ground, hue) => {
    const { container } = render(<Notice variant={variant}>The list did not load.</Notice>);
    const notice = container.querySelector("p.notice");
    expect(notice).toHaveClass(`notice--${variant}`);
    expect(notice).toHaveTextContent(/^The list did not load\.$/);
    expect(notice!.querySelector("svg.notice__icon")).toHaveAttribute("aria-hidden", "true");
    expect(cssRule("Notice.css", `.notice--${variant}`)).toBe(`background: var(${ground});`);
    expect(cssRule("Notice.css", `.notice--${variant} .notice__icon`)).toBe(`color: var(${hue});`);
  });

  it("tells a screen reader nothing unless asked", () => {
    const { container } = render(
      <Notice variant="failed" alert={false}>
        The list did not load.
      </Notice>,
    );
    expect(container.querySelector("p.notice")).not.toHaveAttribute("role");
  });

  it("is an alert, or a status, when asked", () => {
    render(
      <>
        <Notice variant="failed" alert>
          That did not work.
        </Notice>
        <Notice variant="done" status>
          Meera Iyer is added.
        </Notice>
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("That did not work.");
    expect(screen.getByRole("status")).toHaveTextContent("Meera Iyer is added.");
  });
});
