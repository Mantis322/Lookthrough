import { serializeEvidence, type Recomputed } from "@lookthrough/core";
import type { Currency } from "../lib/amount";
import { ownersCsv } from "../lib/csv";
import { download } from "../lib/keys";

/** The only lasting copies: RPC forgets the events after about seven days. */
export function Downloads({ id, computed, currency, spent }: { id: bigint; computed: Recomputed; currency: Currency; spent?: Set<number> }) {
  return (
    <>
      <p>Testnet forgets events after about seven days. Save these to check or repeat this computation later.</p>
      <div className="actions">
        <button type="button" className="button-quiet" onClick={() => download(`${id}.report.json`, computed.report)}>
          Download report
        </button>
        <button type="button" className="button-quiet" onClick={() => download(`${id}.json`, serializeEvidence(computed.evidence))}>
          Download evidence file
        </button>
        <button
          type="button"
          className="button-quiet"
          onClick={() => download(`${id}.owners.csv`, ownersCsv({ snapshot: computed.snapshot, leaves: computed.leaves, currency, spent }), "text/csv;charset=utf-8")}
        >
          Download owners (CSV)
        </button>
      </div>
    </>
  );
}
