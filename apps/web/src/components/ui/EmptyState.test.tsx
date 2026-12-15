import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "./Button";
import { cssRule } from "./cssRule";
import { EmptyState } from "./EmptyState";
import { SkeletonLines } from "./SkeletonLines";

afterEach(() => {
  cleanup();
});

describe("EmptyState", () => {
  it("says what will be here, and adds no heading to the page", () => {
    const { container } = render(
      <EmptyState title="No bids yet">Your first bid shows here.</EmptyState>,
    );
    expect(screen.getByText("No bids yet")).toBeInTheDocument();
    expect(screen.getByText("Your first bid shows here.")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(container.querySelector(".empty-state__action")).toBeNull();
  });

  it("can hold the action that fills it", () => {
    render(
      <EmptyState title="No bids yet" action={<Button variant="primary">New bid</Button>}>
        Your first bid shows here.
      </EmptyState>,
    );
    expect(screen.getByRole("button", { name: "New bid" })).toBeInTheDocument();
  });

  it("is a dashed box", () => {
    expect(cssRule("EmptyState.css", ".empty-state")).toContain("border: 1.5px dashed var(--rule)");
  });
});

describe("SkeletonLines", () => {
  it("draws as many lines as asked, three by default, and is not read out", () => {
    const { container, rerender } = render(<SkeletonLines />);
    const box = container.querySelector(".skeleton-lines");
    expect(box).toHaveAttribute("aria-hidden", "true");
    expect(box!.children).toHaveLength(3);
    rerender(<SkeletonLines lines={5} />);
    expect(box!.children).toHaveLength(5);
  });
});
