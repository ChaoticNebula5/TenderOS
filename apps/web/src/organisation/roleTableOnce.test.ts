import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { RolePermissionsResponse } from "../api/client";
import { forgetRoleTable, useRoleTableOnce } from "./roleTableOnce";

// The role table read once for the tab: one request for any number of pages
// that ask, null until it is read, and a failed read that is not kept.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, listRolePermissions: vi.fn() };
});

const listRolePermissions = vi.mocked(apiClient.listRolePermissions);

const TABLE: RolePermissionsResponse[] = [
  { role: "admin", actions: ["create_bid", "final_readiness_approval"] },
  { role: "approver", actions: ["final_readiness_approval"] },
];

// Lets every answer already given land.
const settle = () => act(async () => {});

afterEach(() => {
  cleanup();
  forgetRoleTable();
  vi.resetAllMocks();
});

describe("useRoleTableOnce", () => {
  it("is null until the table is read, then the table", async () => {
    let answer: (table: RolePermissionsResponse[]) => void = () => {};
    listRolePermissions.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { result } = renderHook(() => useRoleTableOnce());
    expect(result.current).toBeNull();
    await settle();
    expect(result.current).toBeNull();

    await act(async () => answer(TABLE));
    expect(result.current).toEqual(TABLE);
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
  });

  it("makes one request for two pages that ask at once, and gives both the table", async () => {
    listRolePermissions.mockResolvedValue(TABLE);
    const first = renderHook(() => useRoleTableOnce());
    const second = renderHook(() => useRoleTableOnce());

    await waitFor(() => expect(first.result.current).toEqual(TABLE));
    await waitFor(() => expect(second.result.current).toEqual(TABLE));
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
  });

  it("does not read again however often the page draws", async () => {
    listRolePermissions.mockResolvedValue(TABLE);
    const { result, rerender } = renderHook(() => useRoleTableOnce());
    await waitFor(() => expect(result.current).toEqual(TABLE));

    rerender();
    rerender();
    await settle();
    expect(result.current).toEqual(TABLE);
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
  });

  it("gives a later page the table at its first draw, with no request", async () => {
    listRolePermissions.mockResolvedValue(TABLE);
    const first = renderHook(() => useRoleTableOnce());
    await waitFor(() => expect(first.result.current).toEqual(TABLE));
    first.unmount();

    const drawn: (readonly RolePermissionsResponse[] | null)[] = [];
    renderHook(() => {
      const roles = useRoleTableOnce();
      drawn.push(roles);
      return roles;
    });
    await settle();
    expect(drawn[0]).toEqual(TABLE);
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
  });

  it("keeps the table for the next page when the one that asked has gone", async () => {
    let answer: (table: RolePermissionsResponse[]) => void = () => {};
    listRolePermissions.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const first = renderHook(() => useRoleTableOnce());
    first.unmount();
    await act(async () => answer(TABLE));

    const second = renderHook(() => useRoleTableOnce());
    expect(second.result.current).toEqual(TABLE);
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
  });

  it("does not keep a read that failed: the next page tries again", async () => {
    listRolePermissions.mockRejectedValueOnce(new Error("no answer")).mockResolvedValueOnce(TABLE);
    const first = renderHook(() => useRoleTableOnce());
    await settle();
    expect(first.result.current).toBeNull();
    expect(listRolePermissions).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = renderHook(() => useRoleTableOnce());
    expect(second.result.current).toBeNull();
    await waitFor(() => expect(second.result.current).toEqual(TABLE));
    expect(listRolePermissions).toHaveBeenCalledTimes(2);
  });

  it("reads again for the next page once the table is forgotten", async () => {
    listRolePermissions.mockResolvedValue(TABLE);
    const first = renderHook(() => useRoleTableOnce());
    await waitFor(() => expect(first.result.current).toEqual(TABLE));
    first.unmount();

    forgetRoleTable();
    const second = renderHook(() => useRoleTableOnce());
    expect(second.result.current).toBeNull();
    await waitFor(() => expect(second.result.current).toEqual(TABLE));
    expect(listRolePermissions).toHaveBeenCalledTimes(2);
  });
});
