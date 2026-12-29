import type { GateResponse, GateType } from "../api/client";

// A run's review of one kind, as it stands now. A review that was sent back
// stays as it was decided and opens again as a new one, so a run can hold
// several of a kind: the latest is the one with the highest send_back_number, a
// first opening (null) counting as 0. The api lists them in the order they
// opened, so the last is the same one; the number says so without relying on
// that order.
//
// Its own file because two readers ask it: useLatestRunGate.ts for the pages not
// yet rebuilt, and the Requirements page, which reads the run's reviews itself.
export function latestGate<Kind extends GateType>(
  gates: readonly GateResponse[],
  kind: Kind,
): Extract<GateResponse, { gate_type: Kind }> | null {
  type Wanted = Extract<GateResponse, { gate_type: Kind }>;
  return gates
    .filter((gate): gate is Wanted => gate.gate_type === kind)
    .reduce<Wanted | null>(
      (latest, gate) =>
        latest === null || (gate.send_back_number ?? 0) > (latest.send_back_number ?? 0)
          ? gate
          : latest,
      null,
    );
}
