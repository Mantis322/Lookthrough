import type { Distribution } from "@lookthrough/core";
import { fundIssuer } from "../lib/chain";
import { useAsync } from "../lib/useAsync";
import { Address } from "./bits";

/** Whether the account that funded a payout also issued the fund token. Information, not a verdict. */
export function FundedBy({ d }: { d: Distribution }) {
  const found = useAsync(() => fundIssuer(d.asset), `issuer ${d.asset}`);
  if (found.loading) return "Checking";
  if (found.error !== undefined) return <span className="quiet">Could not be checked</span>;
  if (!found.data) return "Unknown. This token does not say which account issued it.";
  if (found.data === d.issuer) return "Yes. The account that funded this also issued the fund token.";
  return (
    <>
      Not confirmed. The fund token was issued by <Address value={found.data} />, and a different account funded this payout. Anyone can pay a fund's
      owners.
    </>
  );
}
