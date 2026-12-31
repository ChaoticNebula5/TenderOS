import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusFirst, holdRow } from "./rowFocus";
import { rowId } from "./rowIds";
import type { ListPlace } from "./useListPlace";

// Where focus goes after something was done to a row: to the row, unless the person
// has gone on to something else meanwhile.

const holds = vi.fn();
const place = { holdRow: holds } as unknown as ListPlace;
const at = (id: string) => document.getElementById(id)!;

beforeEach(() => {
  document.body.innerHTML = `
    <h1 id="title" tabindex="-1">Title</h1>
    <ul>
      <li><button id="${rowId("one")}">One</button><button id="save">Save</button></li>
      <li><button id="${rowId("two")}">Two</button></li>
    </ul>`;
  holds.mockClear();
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("the first that is there", () => {
  it("is taken, and the title when none is", () => {
    focusFirst(["gone", rowId("two"), rowId("one")], at("title"));
    expect(document.activeElement).toBe(at(rowId("two")));
    focusFirst(["gone"], at("title"));
    expect(document.activeElement).toBe(at("title"));
  });
});

describe("a row whose buttons are written again", () => {
  it("takes the focus from what was pressed in it, and the page does not move", () => {
    const focus = vi.spyOn(at(rowId("one")), "focus");
    at("save").focus();
    holdRow("one", place);
    expect(document.activeElement).toBe(at(rowId("one")));
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(holds).toHaveBeenCalledExactlyOnceWith("one");
  });

  it("also when the button has gone already, and nothing has the focus", () => {
    holdRow("one", place);
    expect(document.activeElement).toBe(at(rowId("one")));
  });

  it("not from another row, where the person has gone on", () => {
    at(rowId("two")).focus();
    holdRow("one", place);
    expect(document.activeElement).toBe(at(rowId("two")));
    expect(holds).toHaveBeenCalledOnce();
  });
});
