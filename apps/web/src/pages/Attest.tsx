import { reportAttestationMessage, signAttestation, type AttestorKey, type Distribution, type Recomputed } from "@lookthrough/core";
import { bytesToHex } from "@noble/hashes/utils.js";
import { useState } from "react";
import { Action, ErrorNotice } from "../components/Action";
import { Address, Loading, Notice } from "../components/bits";
import { FromTheIssuer, ReportFile, type Opened } from "../components/ReportFile";
import { FileInput } from "../components/FileInput";
import { FundedBy } from "../components/FundedBy";
import { Pane } from "../components/Pane";
import { Comparisons, SourceNote } from "../components/Verify";
import { client, currency, testnet } from "../lib/chain";
import { amountsOf, check, report } from "../lib/distribution";
import { download, keyFiles, readSecretKey } from "../lib/keys";
import { formatMoney, type Currency } from "../lib/amount";
import { knownNames } from "../lib/knownNames";
import { statusLabel, type StatusName } from "../lib/status";
import { parseId } from "../router";
import { useWallet } from "../wallet";

interface Checked {
  d: Distribution;
  status: StatusName;
  /** a recomputation, or for a follow-up the opened report file */
  computed?: Recomputed;
  list?: Opened;
  money: Currency;
}

export default function Attest({ initial }: { initial: string }) {
  const [key, setKey] = useState<AttestorKey>();
  const [keyNote, setKeyNote] = useState("");
  const [keyError, setKeyError] = useState<unknown>();
  const [idText, setIdText] = useState(initial);
  const [state, setState] = useState<{ busy?: boolean; checked?: Checked; error?: unknown }>({});
  const { signer, open } = useWallet();

  async function recomputeIt() {
    const id = parseId(idText.trim());
    if (id === undefined) return setState({ error: new Error("Enter the payout number, such as 3.") });
    setState({ busy: true });
    try {
      const contract = client();
      const d = await contract.get(id);
      const [status, computed, money] = await Promise.all([contract.status(id), d.parent ? undefined : report(d, true), currency(d.payout)]);
      setState({ checked: { d, status, computed, money } });
    } catch (error) {
      setState({ error });
    }
  }

  const checked = state.checked;
  const rows = checked?.computed && check(checked.d, checked.computed);
  // openReport already refused any file that differs from the contract
  const signable = checked?.d.parent ? checked.list : rows?.every((r) => r.matches) ? checked?.computed : undefined;
  const rightKey = key && checked?.d.attestor && bytesToHex(key.publicKey) === bytesToHex(checked.d.attestor);

  return (
    <>
      <h1>Sign what you have checked</h1>
      <p>
        An attestor recomputes a published snapshot and signs it with an ML-DSA-65 key, a signature scheme built to resist quantum computers. Nobody
        can collect until the contract has verified that signature.
      </p>

      <section aria-labelledby="key">
        <h2 id="key">1. Your key</h2>
        <p>The key is created and used in this browser. It is never sent or stored. Keep the secret file; hand the issuer only the public file.</p>
        <div className="actions">
          <button
            type="button"
            className="button-quiet"
            onClick={() => {
              const files = keyFiles();
              download("lookthrough-attestor-key.json", files.secretFile);
              download("lookthrough-attestor-public-key.json", files.publicFile);
              setKey(files.key);
              setKeyError(undefined);
              setKeyNote("New key created and both files downloaded.");
            }}
          >
            Create a key file
          </button>
        </div>
        <div className="field">
          <span className="field-title">Or load your secret key file</span>
          <FileInput
            id="keyfile"
            action="Choose key file"
            onFile={(file) => {
              if (!file) return;
              setKeyError(undefined);
              file.text().then(
                (text) => {
                  try {
                    setKey(readSecretKey(text));
                    setKeyNote("Key loaded.");
                  } catch (error) {
                    setKey(undefined);
                    setKeyNote("");
                    setKeyError(error);
                  }
                },
                (error: unknown) => setKeyError(error),
              );
            }}
          />
        </div>
        {keyNote && <Notice tone="ok" title={keyNote} />}
        {keyError !== undefined && <ErrorNotice error={keyError} title="The key could not be loaded" />}
      </section>

      <section aria-labelledby="recompute">
        <h2 id="recompute">2. Recompute the payout</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void recomputeIt();
          }}
        >
          <div className="field">
            <label htmlFor="id">Payout number</label>
            <input id="id" type="text" inputMode="numeric" value={idText} onChange={(e) => setIdText(e.target.value)} />
          </div>
          <button type="submit" className="button" disabled={state.busy}>
            Recompute
          </button>
        </form>
        {state.busy && <Loading>Replaying the ledger. This can take a little while.</Loading>}
        {state.error !== undefined && <ErrorNotice error={state.error} title="Recomputing did not finish" />}
        {checked?.d.parent && (
          <>
            <p>
              Paid by the fund? <FundedBy d={checked.d} />
            </p>
            <FromTheIssuer />
            <p>
              Your signature confirms this exact list. It is not recomputed from the ledger, so check with the issuer that these are the right people
              and amounts before you sign.
            </p>
            {checked.d.snapshot ? (
              <ReportFile key={String(checked.d.id)} distribution={checked.d} onOpen={(list) => setState({ checked: { ...checked, list } })} />
            ) : (
              <Notice tone="info" title="The issuer has not published a list yet">
                <p>There is nothing to sign.</p>
              </Notice>
            )}
            {checked.list && (
              <ul>
                {checked.list.leaves.map((l) => (
                  <li key={l.index}>
                    <Address value={l.holder} keep={8} /> receives {formatMoney(l.amount, checked.money)}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {checked?.computed && (
          <>
            <SourceNote source={checked.computed.source} />
            <Pane snapshot={checked.computed.snapshot} amounts={amountsOf(checked.computed)} currency={checked.money} names={knownNames()} />
            <p>
              Paid by the fund? <FundedBy d={checked.d} />
            </p>
            {rows ? <Comparisons rows={rows} /> : <Notice tone="info" title="The issuer has not published a snapshot yet">
              <p>There is nothing to sign.</p>
            </Notice>}
          </>
        )}
      </section>

      <section aria-labelledby="sign">
        <h2 id="sign">3. Sign and submit</h2>
        {!checked || !signable ? (
          <p className="quiet">Signing unlocks when what you checked here matches the contract.</p>
        ) : checked.status !== "AwaitingAttestation" ? (
          <Notice tone="info" title="This payout is not waiting for a signature">
            <p>Its status: {statusLabel[checked.status]}.</p>
          </Notice>
        ) : !key ? (
          <p>Create or load your key above.</p>
        ) : !rightKey ? (
          <Notice tone="error" title="This is not the key registered for this payout">
            <p>Load the secret file that belongs to the public key the issuer registered.</p>
          </Notice>
        ) : !signer ? (
          <>
            <p>Any funded testnet account can submit the signature and pay the fee.</p>
            <button type="button" className="button" onClick={open}>
              Connect to submit
            </button>
          </>
        ) : (
          <Action
            label="Sign and submit attestation"
            warning="Your signature states that this list is correct, and it opens the payout to collection after the review."
            run={() =>
              client(signer).attest(checked.d.id, signAttestation(reportAttestationMessage(testnet, checked.d.id, { ...signable, report: "" }), key.secretKey))
            }
          />
        )}
      </section>
    </>
  );
}
