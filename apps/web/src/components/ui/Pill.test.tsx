import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cssRule } from "./cssRule";
import { Pill } from "./Pill";

afterEach(() => {
  cleanup();
});

describe("Pill", () => {
  it.each([
    ["amber", "--amber-soft", "--amber"],
    ["slate", "--slate-soft", "--slate"],
    ["alarm", "--alarm-soft", "--alarm"],
    ["neutral", "--sunk", "--ink"],
    ["ink", "--ink", "--on-ink"],
  ] as const)("%s has its words on its own ground", (tone, ground, text) => {
    render(<Pill tone={tone}>Approved</Pill>);
    const pill = screen.getByText("Approved");
    expect(pill).toHaveClass("pill", `pill--${tone}`);
    expect(cssRule("Pill.css", `.pill--${tone}`)).toBe(
      `background: var(${ground}); color: var(${text});`,
    );
  });

  it("is plain text: no icon, and no <strong>, which specs look for", () => {
    const { container } = render(<Pill tone="slate">Partly met</Pill>);
    expect(container.innerHTML).toBe('<span class="pill pill--slate">Partly met</span>');
  });

  it("shows TenderOS at work with a dot that is not read out", () => {
    render(
      <Pill tone="slate" working>
        TenderOS
      </Pill>,
    );
    const pill = screen.getByText("TenderOS");
    expect(pill.querySelector(".pill__dot")).toHaveAttribute("aria-hidden", "true");
    expect(pill).toHaveTextContent(/^TenderOS$/);
  });
});
