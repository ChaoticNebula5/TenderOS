import { useEffect } from "react";
import type { OperationResponse } from "../api/client";
import { useOperation } from "../hooks/useOperation";

// Follows one check to its end and draws nothing: the row says how it goes. A
// component because a page can have several checks going, and a hook cannot be
// called once for each (requirements/useChecks.ts).

interface FollowCheckProps {
  requirementId: string;
  operationId: string;
  onHeard: (requirementId: string, operation: OperationResponse) => void;
}

export function FollowCheck({ requirementId, operationId, onHeard }: FollowCheckProps) {
  const { operation } = useOperation(operationId);
  useEffect(() => {
    if (operation !== null) onHeard(requirementId, operation);
  }, [operation, requirementId, onHeard]);
  return null;
}
