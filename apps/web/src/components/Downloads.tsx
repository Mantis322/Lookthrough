import { serializeEvidence, type Recomputed } from "@lookthrough/core";
import { download } from "../lib/keys";

/** The only lasting copies: RPC forgets the events after about seven days. */
export function Downloads({ id, computed }: { id: bigint; computed: Recomputed }) {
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
      </div>
    </>
  );
}
