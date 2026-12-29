import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { listRequirements } from "./client";

// Only the Requirements page asks for those set aside. To the Bid page, the
// Documents page and the rest they are not on the bid, so the default must not
// change under them. Their tests mock this function: the address is held here.

const fetchMock = vi.fn(
  async (url: string) =>
    new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Url": url },
    }),
);
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockClear();
});
const asked = () => String(fetchMock.mock.calls[0][0]);

it("asks for the live ones", async () => {
  await listRequirements("t-1");
  expect(asked()).toMatch(/\/tenders\/t-1\/requirements$/);
});

it("asks for those set aside as well when it is told to", async () => {
  await listRequirements("t-1", { includeSetAside: true });
  expect(asked()).toMatch(/\/tenders\/t-1\/requirements\?include_set_aside=true$/);
});
