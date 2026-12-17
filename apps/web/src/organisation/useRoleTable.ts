import { useCallback, useEffect, useState } from "react";
import { listRolePermissions } from "../api/client";
import type { RolePermissionsResponse } from "../api/client";

// The api's table of roles and what each may do. The same for every
// organisation, so the page reads it once and keeps it when the person switches.

export interface RoleTable {
  // Null until it is read.
  roles: readonly RolePermissionsResponse[] | null;
  failed: boolean;
  // Reads it again. True once it was read.
  read: () => Promise<boolean>;
}

export function useRoleTable(): RoleTable {
  const [roles, setRoles] = useState<readonly RolePermissionsResponse[] | null>(null);
  const [failed, setFailed] = useState(false);

  const read = useCallback(async () => {
    const table = await listRolePermissions().catch(() => null);
    if (table !== null) setRoles(table);
    setFailed(table === null);
    return table !== null;
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  return { roles, failed, read };
}
