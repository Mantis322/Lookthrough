import type { Comparison, Distribution, Recomputed } from "@lookthrough/core";
import { useEffect, useRef, useState } from "react";
import { check, fromFile, report } from "../lib/distribution";
import { ErrorNotice } from "./Action";
import { FileInput } from "./FileInput";
import { Loading, Notice } from "./bits";

export function SourceNote({ source }: { source: Recomputed["source"] }) {
  return source === "live ledger" ? (
    <p className="quiet">Source: live ledger. The replayed balances were compared with what the contracts hold now.</p>
  ) : (
    <Notice tone="info" title="Source: archived evidence">
      <p>The testnet no longer keeps these events, so this uses the saved evidence file. It cannot be compared with live balances.</p>
    </Notice>
  );
}

export function Comparisons({ rows }: { rows: Comparison[] }) {
  const all = rows.every((r) => r.matches);
  return (
    <>
      <Notice tone={all ? "ok" : "error"} title={all ? "Your computation matches the contract" : "Your computation does not match the contract"}>
        {!all && <p>Do not sign or rely on this snapshot until the difference is explained. If the issuer left holders out of the payout, ask which: the contract does not record it.</p>}
      </Notice>
      <div className="scroll">
        <table className="stack">
          <thead>
            <tr>
              <th scope="col">Value</th>
              <th scope="col">Result</th>
              <th scope="col">Computed here</th>
              <th scope="col">On the contract</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.field}>
                <th scope="row">{r.field}</th>
                <td>{r.matches ? "Matches" : "Differs"}</td>
                <td className="hash" data-label="Computed here: ">{r.computed}</td>
                <td className="hash" data-label="On the contract: ">{r.onChain}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface RecomputeProps {
  distribution: Distribution;
  /** an evidence file reproduced what the contract holds (or nothing is published yet) */
  onFile(computed: Recomputed): void;
}

export function Recompute({ distribution, onFile }: RecomputeProps) {
  const [state, setState] = useState<{ busy?: boolean; result?: Recomputed; error?: unknown }>({});
  const output = useRef<HTMLDivElement>(null);
  // the button was disabled meanwhile, so focus is moved to what it produced
  useEffect(() => {
    if (state.result || state.error !== undefined) output.current?.focus();
  }, [state]);
  const rows = state.result && check(distribution, state.result);
  const run = (work: Promise<Recomputed>, then?: (result: Recomputed) => void) => {
    setState({ busy: true });
    work.then(
      (result) => {
        setState({ result });
        then?.(result);
      },
      (error: unknown) => setState({ error }),
    );
  };
  return (
    <>
      <p>Your browser reads the events, rebuilds the list of owners and compares its fingerprint with the one the issuer published.</p>
      <div className="actions">
        <button type="button" className="button-quiet" disabled={state.busy} onClick={() => run(report(distribution, true))}>
          Recompute this snapshot
        </button>
      </div>
      <div ref={output} tabIndex={-1} className="result">
        {state.busy && <Loading>Replaying the ledger. This can take a little while.</Loading>}
        {state.error !== undefined && <ErrorNotice error={state.error} title="The snapshot could not be recomputed" />}
        {state.result && <SourceNote source={state.result.source} />}
        {rows && <Comparisons rows={rows} />}
        {state.result && !rows && <Notice tone="info" title="Nothing published yet to compare with" />}
      </div>
      <div className="field">
        <span className="field-title">Or check with an evidence file from your disk</span>
        <FileInput
          id="evidence"
          action="Choose evidence file"
          disabled={state.busy}
          onFile={(file) => {
            if (!file) return;
            run(
              file.text().then((text) => fromFile(distribution, text)),
              (result) => {
                if (check(distribution, result)?.every((r) => r.matches) ?? true) onFile(result);
              },
            );
          }}
        />
      </div>
    </>
  );
}
