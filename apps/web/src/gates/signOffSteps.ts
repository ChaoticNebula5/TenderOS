import type { SignOffStep } from "../api/client";

// The steps the sign-off can send the bid back to, as a person reads them. The
// server sends them in run order (send_back_steps).
export const SIGN_OFF_STEP_LABELS: Readonly<Record<SignOffStep, string>> = {
  requirements: "Requirements",
  compliance: "Compliance",
  team: "Team",
  pricing: "Pricing",
  proposal: "Proposal",
};

// Null for anything else a stored decision may hold.
export function signOffStepLabel(step: unknown): string | null {
  return typeof step === "string" && Object.hasOwn(SIGN_OFF_STEP_LABELS, step)
    ? SIGN_OFF_STEP_LABELS[step as SignOffStep]
    : null;
}
