import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { inOrder, keepOrder, useStillOrder } from "./useStillOrder";

interface One {
  id: string;
  rank: number;
}
const one = (id: string, rank = 2): One => ({ id, rank });

describe("an order that keeps still", () => {
  const keep = (before: string[] | null, now: One[]) =>
    keepOrder(
      before,
      now,
      ({ id }) => id,
      ({ rank }) => rank,
    );

  it("is by rank the first time, the api's order inside each", () => {
    expect(keep(null, [one("a"), one("b", 0), one("c", 1), one("d", 0)])).toEqual([
      "b",
      "d",
      "c",
      "a",
    ]);
  });

  it("then moves nothing, whatever its rank becomes", () => {
    expect(keep(["b", "a"], [one("a", 0), one("b", 2)])).toEqual(["b", "a"]);
  });

  it("drops what has gone and puts what is new at the end", () => {
    expect(keep(["b", "a"], [one("new", 0), one("a")])).toEqual(["a", "new"]);
  });

  it("gives the things themselves, in that order", () => {
    const things = [one("a"), one("b")];
    expect(inOrder(["b", "gone", "a"], things, ({ id }) => id)).toEqual([things[1], things[0]]);
  });
});

function still(now: One[], ready = true) {
  const hook = renderHook(
    (props: { now: One[]; ready: boolean }) =>
      useStillOrder(
        props.now,
        ({ id }) => id,
        ({ rank }) => rank,
        props.ready,
      ),
    { initialProps: { now, ready } },
  );
  return {
    ids: () => hook.result.current.map(({ id }) => id),
    first: () => hook.result.current[0],
    next: (now_: One[], ready_ = true) => hook.rerender({ now: now_, ready: ready_ }),
  };
}

describe("a list that keeps still", () => {
  it("is put in order once, and then nothing moves", () => {
    const list = still([one("a"), one("b", 0), one("c", 1)]);
    expect(list.ids()).toEqual(["b", "c", "a"]);
    list.next([one("a", 0), one("b"), one("c")]);
    expect(list.ids()).toEqual(["b", "c", "a"]);
    // The thing itself is the new one.
    expect(list.first().rank).toBe(2);
  });

  it("lets what is new join at the end, whatever its rank, and what goes leave", () => {
    const list = still([one("a"), one("b", 1)]);
    list.next([one("new", 0), one("a"), one("b", 1)]);
    expect(list.ids()).toEqual(["b", "a", "new"]);
    list.next([one("new", 0), one("a")]);
    expect(list.ids()).toEqual(["a", "new"]);
  });

  it("waits for the list to be read before it makes an order", () => {
    const list = still([], false);
    expect(list.ids()).toEqual([]);
    list.next([one("a"), one("b", 0)]);
    expect(list.ids()).toEqual(["b", "a"]);
  });

  it("is put in order when the first things arrive on an empty list", () => {
    const list = still([]);
    list.next([one("a"), one("b", 0)]);
    expect(list.ids()).toEqual(["b", "a"]);
  });
});
