import type { ReactNode } from "react";
import { DecisionStoreContext, useDecisionStore } from "./useDecisionStore";

// Holds the decisions for every page inside it. AppShell renders it once, so it
// stays while a person moves between pages and organisations, and goes when
// they sign out.
export function GateDecisions({ children }: { children: ReactNode }) {
  return (
    <DecisionStoreContext.Provider value={useDecisionStore()}>
      {children}
    </DecisionStoreContext.Provider>
  );
}
