import { bytesToHex } from "@noble/hashes/utils.js";
import { useEffect, useState, type FormEvent } from "react";
import { ErrorNotice, Fee } from "../components/Action";
import { Downloads } from "../components/Downloads";
import { Address, Loading, Notice, TxLink } from "../components/bits";
import { FileInput } from "../components/FileInput";
import { IssuerControls } from "../components/IssuerControls";
import { Pane } from "../components/Pane";
import { SourceNote } from "../components/Verify";
import { formatMoney, parseAmount } from "../lib/amount";
import { client, currency, latestLedger, testnet } from "../lib/chain";
import { amountsOf, report } from "../lib/distribution";
import { field, FieldError, parseSchedule, parseToken, SECONDS_PER_LEDGER } from "../lib/issueForm";
import { readPublicKey } from "../lib/keys";
import { knownNames } from "../lib/knownNames";
import { formatDuration } from "../lib/text";
import { useAsync } from "../lib/useAsync";
import { useWallet } from "../wallet";

export default function Issue({ id, asset, payout }: { id?: bigint; asset: string; payout: string }) {
  return (
    <>
      <h1>{id === undefined ? "Fund a payout" : `Payout ${id}: from funding to published`}</h1>
      {id === undefined ? <Form key={`${asset} ${payout}`} asset={asset} payout={payout} /> : <Progress key={String(id)} id={id} />}
    </>
  );
}

/** the funding transaction of payouts announced in this visit */
const funded = new Map<bigint, { txHash: string; fee: bigint }>();

const pad = (n: number) => String(n).padStart(2, "0");
/** datetime-local wants the user's own wall clock */
const local = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function Form(prefill: { asset: string; payout: string }) {
  const { signer, open } = useWallet();
  const [values, setValues] = useState(() => ({
    asset: prefill.asset,
    payout: prefill.payout,
    total: "",
    recordAt: local(Date.now() + 10 * 60_000),
    reviewMinutes: "10",
    deadline: local(Date.now() + 30 * 86_400_000),
  }));
  const [attestor, setAttestor] = useState<Uint8Array>();
  const [attestorError, setAttestorError] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: unknown; field?: string; message?: string }>({});

  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true });
    try {
      if (!signer) throw new Error("Connect as the issuer first.");
      const asset = field("asset", () => parseToken(values.asset, testnet.passphrase));
      const payout = field("payout", () => parseToken(values.payout, testnet.passphrase));
      const { decimals } = await currency(payout).catch(() => {
        throw new FieldError("payout", "No token answers at this address on testnet.");
      });
      await currency(asset).catch(() => {
        throw new FieldError("asset", "No token answers at this address on testnet.");
      });
      const total = field("total", () => parseAmount(values.total, decimals));
      if (attestorError) throw new FieldError("attestor", attestorError);
      const schedule = parseSchedule(values, await latestLedger(), Date.now());
      const { result, txHash, fee } = await client(signer).announce({ asset, payout, total, ...schedule, attestor: attestor ?? null });
      funded.set(result, { txHash, fee });
      window.location.hash = `#/issue?id=${result}`;
    } catch (error) {
      if (error instanceof FieldError) {
        setState({ field: error.field, message: error.message });
        document.getElementById(error.field)?.focus();
      } else setState({ error });
    }
  }

  const input = (name: keyof typeof values, label: string, hint: string, type = "text") => (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        type={type}
        value={values[name]}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={state.field === name}
        aria-describedby={`${name}-hint`}
        onChange={(e) => setValues({ ...values, [name]: e.target.value })}
      />
      <span className="hint" id={`${name}-hint`}>
        {hint}
      </span>
      {state.field === name && (
        <span className="error-text" role="alert">
          {state.message}
        </span>
      )}
    </div>
  );

  return (
    <>
      <p>
        Your money moves into the distributor contract now. Owners are counted at the record ledger (a ledger is Stellar's block, closed about every five
        seconds), then you publish who gets what. No fund of your own at hand? <a href="#/sandbox">The sandbox makes one.</a>
      </p>
      <form onSubmit={submit} noValidate>
        {input("asset", "Fund token", "Whose holders are paid. A contract id, or CODE:ISSUER.")}
        {input("payout", "Payout token", "What they are paid in: XLM, a contract id, or CODE:ISSUER. You must hold the full total.")}
        {input("total", "Total to pay", "For example 1,000.00")}
        {input("recordAt", "Record date and time", "In your time zone. It becomes an approximate ledger number.", "datetime-local")}
        {input("reviewMinutes", "Review time in minutes", "Time between publishing and collection, for others to check.")}
        {input("deadline", "Claim deadline", "After this you can take back what was not collected.", "datetime-local")}
        <div className="field">
          <span className="field-title">Attestor public key file (optional)</span>
          <FileInput
            id="attestor"
            action="Choose public key file"
            describedBy="attestor-hint"
            onFile={(file) => {
              setAttestor(undefined);
              setAttestorError("");
              void file?.text().then((text) => {
                try {
                  setAttestor(readPublicKey(text));
                } catch (error) {
                  setAttestorError((error as Error).message);
                }
              });
            }}
          />
          <span className="hint" id="attestor-hint">
            An independent person creates it on the <a href="#/attest">attest page</a>. If you sign yourself, it proves nothing extra.
          </span>
          {attestor && <span className="hint">Key read: {bytesToHex(attestor).slice(0, 16)}</span>}
          {attestorError && <span className="error-text">{attestorError}</span>}
        </div>
        <p className="quiet">The network fee for funding is about 4.4 XLM with an attestor and 1 XLM without.</p>
        <p className="quiet">Funding moves real testnet tokens. You can cancel only until the record ledger closes. The contracts are unaudited.</p>
        {signer ? (
          <button type="submit" className="button" disabled={state.busy}>
            Fund payout
          </button>
        ) : (
          <button type="button" className="button" onClick={open}>
            Connect to fund
          </button>
        )}
        {state.busy && <Loading>Waiting for your signature and the network</Loading>}
        {state.error !== undefined && <ErrorNotice error={state.error} address={signer?.address} title="The payout was not funded" />}
      </form>
    </>
  );
}

function Progress({ id }: { id: bigint }) {
  const { signer } = useWallet();
  const head = useAsync(async () => {
    const contract = client();
    const d = await contract.get(id);
    const [status, money, ledger] = await Promise.all([contract.status(id), currency(d.payout), latestLedger()]);
    return { d, status, money, ledger };
  }, `issue ${id}`);
  const status = head.data?.status;
  const recorded = status !== undefined && status !== "AwaitingRecord" && status !== "Cancelled";
  const computed = useAsync(async () => (recorded && !head.data!.d.parent ? report(head.data!.d) : undefined), `issue report ${id} ${recorded}`);

  useEffect(() => {
    if (status !== "AwaitingRecord") return;
    const timer = setInterval(head.reload, 5000);
    return () => clearInterval(timer);
  }, [status, head.reload]);

  // right after funding, the node that answers may not have the payout yet
  const [retries, setRetries] = useState(0);
  useEffect(() => {
    if (head.error === undefined || retries >= 5) return;
    const timer = setTimeout(() => {
      setRetries(retries + 1);
      head.reload();
    }, 3000);
    return () => clearTimeout(timer);
  }, [head.error, retries, head.reload]);

  const sent = funded.get(id);
  const receipt = sent && (
    <p>
      <TxLink hash={sent.txHash} />. <Fee stroops={sent.fee} />
    </p>
  );

  if (!head.data) {
    return (
      <>
        {receipt}
        {head.error !== undefined ? (
          <ErrorNotice error={head.error} title="This payout could not be read" retry={head.reload} />
        ) : (
          <Loading>Reading the contract</Loading>
        )}
      </>
    );
  }

  const { d, money, ledger } = head.data;
  const published = d.snapshot !== null;
  const left = Math.max(0, d.recordLedger - ledger + 1);
  const state = (done: boolean, current: boolean) => (done ? "done" : current ? "current" : "pending");

  if (d.parent) {
    return (
      <p>
        This is a follow-up payout. <a href={`#/d/${id}`}>Write its list on the payout page</a>.
      </p>
    );
  }
  return (
    <>
      {status === "Cancelled" && <Notice tone="info" title="This payout was cancelled and refunded" />}
      <ol className="steps" hidden={status === "Cancelled"}>
        <li data-state="done">
          <h3>Funded</h3>
          <p>
            {formatMoney(d.total, money)} is held by the contract, funded by <Address value={d.issuer} />.
          </p>
          {receipt}
        </li>
        <li data-state={state(recorded, !recorded)}>
          <h3>{recorded ? "Record ledger passed" : "Waiting for the record ledger"}</h3>
          <p role="status">
            {recorded
              ? `Holdings are counted as of ledger ${d.recordLedger}.`
              : `${left} ledgers to go, about ${formatDuration(left * SECONDS_PER_LEDGER)}. You can close this page and come back to this address.`}
          </p>
        </li>
        <li data-state={state(published, recorded && !published)}>
          <h3>Resolve and review</h3>
          <p>{published ? "Done." : recorded ? "Check the owners below before you publish." : "Starts after the record ledger."}</p>
        </li>
        <li data-state={state(published, false)}>
          <h3>Publish</h3>
          <p>
            {published ? (
              <>
                Snapshot published. <a href={`#/d/${id}`}>See the payout page</a>.
                {status === "AwaitingAttestation" && (
                  <>
                    {" "}
                    Your attestor now signs on the <a href={`#/attest?id=${id}`}>attest page</a>.
                  </>
                )}
              </>
            ) : (
              "Writes the fingerprint of the list to the contract."
            )}
          </p>
        </li>
      </ol>

      {recorded && computed.loading && <Loading>Replaying the ledger to find the owners</Loading>}
      {computed.error !== undefined && <ErrorNotice error={computed.error} title="The owners could not be worked out" retry={computed.reload} />}
      {computed.data && (
        <>
          <SourceNote source={computed.data.source} />
          <Pane snapshot={computed.data.snapshot} amounts={amountsOf(computed.data)} currency={money} names={knownNames()} />
          {published && <Downloads id={id} computed={computed.data} currency={money} />}
        </>
      )}

      {status !== "Cancelled" && signer?.address !== d.issuer && <Notice tone="info" title="Connect as the issuer to publish or cancel" />}
      <IssuerControls distribution={d} status={head.data.status} computed={computed.data} currency={money} onDone={head.reload} />
    </>
  );
}
