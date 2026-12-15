import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Card } from "./Card";

afterEach(() => {
  cleanup();
});

describe("Card", () => {
  it("is a plain box unless told otherwise", () => {
    const { container } = render(<Card>Nothing to name</Card>);
    expect(container.innerHTML).toBe('<div class="card">Nothing to name</div>');
  });

  it("is the element the page needs, named by the caller's own heading", () => {
    render(
      <Card as="section" className="account-card" aria-labelledby="account">
        <h2 id="account" className="card__title">
          Your account
        </h2>
      </Card>,
    );
    expect(screen.getByRole("region", { name: "Your account" })).toHaveClass(
      "card",
      "account-card",
    );
  });

  it.each([
    ["article", "article"],
    ["li", "listitem"],
  ] as const)("can be an %s", (as, role) => {
    render(<Card as={as}>Kaveri Metro</Card>);
    expect(screen.getByRole(role)).toHaveTextContent("Kaveri Metro");
  });
});
