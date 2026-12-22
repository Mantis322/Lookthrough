import { testnet } from "@lookthrough/core";
import { TxLink } from "./bits";

const steps = [
  ["announce", "Funded"],
  ["publish", "Published"],
  ["attest", "Attested"],
  ["alice", "First owner paid"],
  ["bob", "Second owner paid"],
  ["carol", "Third owner paid"],
] as const;

/** Recorded with the deployment, so the links outlive RPC's memory of the events. */
export function FeaturedTransactions() {
  const hashes = testnet.featuredTransactions;
  if (!hashes) return null;
  return (
    <details>
      <summary>Its transactions on testnet</summary>
      <ul>
        {steps.map(([key, label]) => (
          <li key={key}>
            <TxLink hash={hashes[key]}>{label}</TxLink>
          </li>
        ))}
      </ul>
    </details>
  );
}
