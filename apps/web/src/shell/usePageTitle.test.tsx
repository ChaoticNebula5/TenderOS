import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { usePageTitle } from "./usePageTitle";

function Page({ title }: { title: string }) {
  usePageTitle(title);
  return null;
}

beforeEach(() => {
  document.title = "TenderOS";
});
afterEach(() => {
  cleanup();
});

it("is the page, then the app, and follows a page whose name changes", () => {
  const { rerender } = render(<Page title="Konark Infra Systems" />);
  expect(document.title).toBe("Konark Infra Systems, TenderOS");
  rerender(<Page title="Asha Rao's organisation" />);
  expect(document.title).toBe("Asha Rao's organisation, TenderOS");
});

it("is the app's own name again once the page is left, as index.html has it", () => {
  render(<Page title="Konark Infra Systems" />).unmount();
  expect(document.title).toBe("TenderOS");
  expect(readFileSync(join(process.cwd(), "index.html"), "utf8")).toContain(
    "<title>TenderOS</title>",
  );
});

it("is the next page's when one takes the place of another", () => {
  const { rerender } = render(<Page key="1" title="First" />);
  rerender(<Page key="2" title="Second" />);
  expect(document.title).toBe("Second, TenderOS");
});
