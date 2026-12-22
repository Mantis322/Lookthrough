import { formatDate } from "./text";

export type StatusName =
  | "AwaitingRecord"
  | "AwaitingSnapshot"
  | "AwaitingAttestation"
  | "InReview"
  | "Open"
  | "Expired"
  | "Cancelled"
  | "Reclaimed";

export const statusLabel: Record<StatusName, string> = {
  AwaitingRecord: "Waiting for the record ledger",
  AwaitingSnapshot: "Waiting for the snapshot",
  AwaitingAttestation: "Waiting for the attestor",
  InReview: "In review",
  Open: "Open for collection",
  Expired: "Past the claim deadline",
  Cancelled: "Cancelled",
  Reclaimed: "Closed",
};

/** Nothing is left in the contract for anyone, so there is nothing to collect or reclaim. */
export const paidInFull = (status: StatusName, d: { total: bigint; paid: bigint }) => (status === "Open" || status === "Expired") && d.paid === d.total;

export const statusText = (status: StatusName, d: { total: bigint; paid: bigint }) => (paidInFull(status, d) ? "Fully paid" : statusLabel[status]);

export interface Timing {
  recordLedger: number;
  claimDeadline: bigint;
  opensAt?: bigint;
  latestLedger?: number;
}

export function nextStep(status: StatusName, t: Timing): string {
  const deadline = formatDate(t.claimDeadline);
  switch (status) {
    case "AwaitingRecord": {
      const left = t.latestLedger === undefined ? "" : ` That is about ${Math.max(0, t.recordLedger - t.latestLedger + 1)} ledgers from now, at roughly 5 seconds each.`;
      return `Holdings are counted as they stand at ledger ${t.recordLedger}.${left} Until then the issuer can still cancel.`;
    }
    case "AwaitingSnapshot":
      return `The record ledger has passed. The issuer now works out who owned what and publishes the snapshot. It must do so before ${deadline}.`;
    case "AwaitingAttestation":
      return "The snapshot is published. The attestor has to recompute it and sign before anyone can collect.";
    case "InReview":
      return `Anyone can check the snapshot now. Collection opens ${t.opensAt === undefined ? "after the review" : formatDate(t.opensAt)}.`;
    case "Open":
      return `Owners can collect until ${deadline}. After that the issuer can take back what is left.`;
    case "Expired":
      return `Collection closed on ${deadline}. The issuer can now reclaim what was not paid.`;
    case "Cancelled":
      return "The issuer cancelled this payout before the record ledger and got the funds back.";
    case "Reclaimed":
      return "The claim deadline passed and the issuer took back what was not paid.";
  }
}
