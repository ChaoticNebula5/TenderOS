import type { ReactNode } from "react";
import { AuthContext } from "./authContextValue";

// Tests only. Screens rendered inside the real TenderLayout need an auth
// context since PR 48 (a bid's URL selects the bid's organisation); a test
// about the screen itself has no session to speak of, so this stands in:
// no person, no organisation, and selecting one does nothing.
export function StandInAuthProvider({ children }: { children: ReactNode }) {
  return (
    <AuthContext.Provider
      value={{
        meResponse: null,
        organizationId: null,
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
