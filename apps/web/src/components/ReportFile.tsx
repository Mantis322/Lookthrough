import { openReport, type Distribution } from "@lookthrough/core";
import { useState } from "react";
import { testnet } from "../lib/chain";
import { followUpLists } from "../lib/distribution";
import { ErrorNotice } from "./Action";
import { Notice } from "./bits";
import { FileInput } from "./FileInput";

export type Opened = ReturnType<typeof openReport>;

/** Said wherever a follow-up list is shown, because it is trusted differently from a computed one. */
export function FromTheIssuer() {
  return (
    <Notice tone="info" title="This list comes from the issuer, not from the ledger">
      <p>
        It splits an amount that was held for a contract Lookthrough cannot see through. Checking the report file proves it is exactly the list
        published on the contract. It does not prove that these are the right people or the right amounts.
      </p>
    </Notice>
  );
}

export function ReportFile({ distribution, onOpen }: { distribution: Distribution; onOpen(list: Opened): void }) {
  const [error, setError] = useState<unknown>();
  return (
    <div className="field">
      <span className="field-title">Load the report file from the issuer</span>
      <FileInput
        id="report-file"
        action="Choose report file"
        onFile={(file) => {
          setError(undefined);
          void file?.text().then((json) => {
            try {
              const list = openReport({ config: testnet, distribution, json });
              followUpLists.set(`${distribution.id}`, list);
              onOpen(list);
            } catch (e) {
              setError(e);
            }
          });
        }}
      />
      {error !== undefined && <ErrorNotice error={error} title="The report file was not accepted" />}
    </div>
  );
}
