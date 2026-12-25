import { useEffect, useState } from "react";
import { listRolePermissions } from "../api/client";
import type { RolePermissionsResponse } from "../api/client";

// The api's table of roles and what each may do, read once and kept while the
// tab is open. It is the same for every organisation and every person, and
// the Bid page needs it on nearly every bid ("An approver or an admin has the
// last word"), so reading it on every open would spend the address's request
// limit on an answer that does not change.
//
// A read that fails is not kept: the next page that asks tries again. Until
// it is read the answer is null, and each sentence that needs it is written
// to stand without it.

type Roles = readonly RolePermissionsResponse[];

let kept: Roles | null = null;
let reading: Promise<Roles | null> | null = null;

function read(): Promise<Roles | null> {
  reading ??= listRolePermissions().then(
    (table) => {
      kept = table;
      return table;
    },
    () => {
      reading = null;
      return null;
    },
  );
  return reading;
}

export function useRoleTableOnce(): Roles | null {
  const [roles, setRoles] = useState<Roles | null>(kept);
  useEffect(() => {
    // Asked even when the table is kept: a page that drew a moment before
    // another page's read landed gets it here, and no second request is made.
    let here = true;
    void read().then((table) => {
      if (here && table !== null) setRoles(table);
    });
    return () => {
      here = false;
    };
  }, []);
  return roles;
}

// For a test: the next page reads the table again.
export function forgetRoleTable(): void {
  kept = null;
  reading = null;
}
