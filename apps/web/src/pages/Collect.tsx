import { HistoryGapError, type Distribution } from "@lookthrough/core";
import { useEffect, useState } from "react";
import { ErrorNotice } from "../components/Action";
import { Claim } from "../components/Claim";
import { Address, Loading, Notice } from "../components/bits";
import { formatMoney, type Currency } from "../lib/amount";
import { client, currency } from "../lib/chain";
import { parseDestination } from "../lib/destination";
import { featured } from "../lib/featured";
import { check, followUpLists, report, type PayoutList } from "../lib/distribution";
import { statusLabel, type StatusName } from "../lib/status";
import { shorten } from "../lib/text";
import { useAsync } from "../lib/useAsync";
import { useWallet } from "../wallet";

/** shortcut: the newest 50 payouts, one replay each; needs an index service once there are more */
const LIMIT = 50;

interface Item {
  d: Distribution;
  status: StatusName;
  money: Currency;
  list: PayoutList;
  index: number;
  collected: boolean;
}

interface Scan {
  checked: number;
  total: number;
  items: Item[];
  failed: { id: bigint; error: unknown }[];
  /** follow-up payouts, whose lists only their report files hold */
  followUps: bigint[];
  error?: unknown;
  done: boolean;
}

type Candidate = Distribution & { status: StatusName };

const published = ["AwaitingAttestation", "InReview", "Open"];

/** Every recent payout someone could still collect from. */
async function recent(): Promise<Candidate[]> {
  const { items } = await client().list({ limit: LIMIT });
  return (
    items
      .filter((d) => d.snapshot && published.includes(d.status))
      // money left first; within each group the newest first
      .sort((a, b) => Number(a.paid === a.total) - Number(b.paid === b.total) || Number(b.id - a.id))
  );
}

async function fetchOne(id: bigint): Promise<Candidate> {
  const contract = client();
  const [d, status] = await Promise.all([contract.get(id), contract.status(id)]);
  return { ...d, status };
}

/** The one payout a link names, even past its deadline: its owner should learn that. */
const only = (id: bigint) => async () => [await fetchOne(id)].filter((d) => d.snapshot && !d.cancelled);

async function scan(holder: string, source: () => Promise<Candidate[]>, update: (s: Scan) => void, cancelled: () => boolean) {
  const state: Scan = { checked: 0, total: 0, items: [], failed: [], followUps: [], done: false };
  const newest = (a: bigint, b: bigint) => Number(b - a);
  // answers arrive in any order, rows must not
  const emit = () =>
    !cancelled() &&
    update({
      ...state,
      items: [...state.items].sort((a, b) => Number(a.collected) - Number(b.collected) || newest(a.d.id, b.d.id)),
      failed: [...state.failed].sort((a, b) => newest(a.id, b.id)),
      followUps: [...state.followUps].sort(newest),
    });
  try {
    const candidates = await source();
    state.total = candidates.length;
    emit();
    const inspect = async (d: Candidate) => {
      try {
        // a follow-up list cannot be recomputed: it exists only in its report file, which openReport already checked
        const computed = d.parent ? undefined : await report(d);
        const list = computed ?? followUpLists.get(`${d.id}`);
        if (!list) state.followUps.push(d.id);
        const leaf = list?.leaves.find((l) => l.holder === holder);
        if (list && leaf) {
          if (computed && !check(d, computed)!.every((r) => r.matches)) throw new Error("The published snapshot differs from the recomputed one.");
          const [money, collected] = await Promise.all([currency(d.payout), client().isSpent(d.id, leaf.index)]);
          state.items.push({ d, status: d.status, money, list, index: leaf.index, collected });
        }
      } catch (error) {
        state.failed.push({ id: d.id, error });
      }
      state.checked++;
      emit();
    };
    let next = 0;
    // three at a time: one replay takes seconds, and more would be throttled by the public RPC
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (next < candidates.length && !cancelled()) await inspect(candidates[next++]!);
      }),
    );
  } catch (error) {
    state.error = error;
  }
  state.done = true;
  emit();
}

const allPayouts = <a href="#/collect">Check all payouts instead</a>;

export default function Collect({ initial, payout }: { initial: string; payout?: bigint }) {
  const { signer, open } = useWallet();
  const [text, setText] = useState(initial);
  const [holder, setHolder] = useState("");
  const [inputError, setInputError] = useState("");
  const [result, setResult] = useState<Scan>();
  const [run, setRun] = useState(0);
  const named = useAsync(async () => {
    if (payout === undefined) return undefined;
    const d = await fetchOne(payout);
    return { d, money: await currency(d.payout) };
  }, `named ${payout}`);
  // nothing to look up in a payout without a list
  const closed = named.data && (named.data.d.cancelled ? "was cancelled" : !named.data.d.snapshot ? "has no published list" : undefined);

  function look(address: string) {
    try {
      const { base } = parseDestination(address);
      if (!base) throw new Error("Enter the account or contract that holds the position, not a muxed contract.");
      setInputError("");
      setHolder(base);
      setRun((n) => n + 1);
    } catch (error) {
      setInputError((error as Error).message);
    }
  }

  useEffect(() => {
    if (signer) {
      setText(signer.address);
      look(signer.address);
    } else if (initial) look(initial);
  }, [signer?.address]);

  useEffect(() => {
    if (!holder) return;
    let stale = false;
    setResult(undefined);
    void scan(holder, payout === undefined ? recent : only(payout), setResult, () => stale);
    return () => {
      stale = true;
    };
  }, [holder, run]);

  const example = featured && [...featured.amounts.keys()].find((a) => a.startsWith("G"));

  const forgotten = result?.failed.filter((f) => f.error instanceof HistoryGapError).map((f) => String(f.id)) ?? [];
  const partial = Boolean(result?.failed.length || result?.followUps.length);

  if (payout !== undefined && (closed || named.error !== undefined)) {
    return (
      <>
        <h1>Collect what is yours</h1>
        {closed ? (
          <p>
            Payout {String(payout)} {closed}.
          </p>
        ) : (
          <ErrorNotice error={named.error} title="This payout could not be read" retry={named.reload} />
        )}
        <p>{allPayouts}</p>
      </>
    );
  }

  return (
    <>
      <h1>Collect what is yours</h1>
      {payout === undefined ? (
        <p>Money you own through a pool or a vault shows up here, next to what you hold directly.</p>
      ) : named.data ? (
        <>
          <p>
            You are looking at payout {String(payout)}: {formatMoney(named.data.d.total, named.data.money)} from <Address value={named.data.d.issuer} />.
            {!signer && " Connect your wallet to see whether it owes you something."}
          </p>
          <p>{allPayouts}</p>
        </>
      ) : (
        <Loading>Reading the contract</Loading>
      )}
      {!signer && (
        <div className="actions">
          <button type="button" className="button" onClick={open}>
            Connect
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          look(text);
        }}
      >
        <div className="field">
          <label htmlFor="address">{signer ? "Address" : "Or paste an address to look only"}</label>
          <input
            id="address"
            type="text"
            value={text}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={inputError !== ""}
            onChange={(e) => setText(e.target.value)}
          />
          {inputError && (
            <span className="error-text" role="alert">
              {inputError}
            </span>
          )}
        </div>
        <div className="actions">
          <button type="submit" className="button-quiet">
            Look up
          </button>
          {!signer && example && (payout === undefined || payout === featured!.id) && (
            <button
              type="button"
              className="button-quiet"
              onClick={() => {
                setText(example);
                look(example);
              }}
            >
              Try an owner of payout {String(featured!.id)}
            </button>
          )}
        </div>
      </form>

      <section aria-live="polite">
        {holder && !result?.done && (
          <Loading>
            {payout !== undefined ? `Checking payout ${payout}` : result?.total ? `Checked ${result.checked} of ${result.total} payouts` : "Reading the payouts"}
          </Loading>
        )}
        {result?.error !== undefined && <ErrorNotice error={result.error} title="The payouts could not be read" retry={() => setRun((n) => n + 1)} />}
        {result?.done && result.error === undefined && result.items.length === 0 && payout !== undefined && !partial && (
          <Notice tone="info" title={`Payout ${payout} does not list ${shorten(holder)}`}>
            <p>{allPayouts}</p>
          </Notice>
        )}
        {result?.done && result.error === undefined && result.items.length === 0 && payout === undefined && (
          <Notice tone="info" title={`Nothing ${partial ? "found " : ""}to collect for ${shorten(holder)}`}>
            <p>
              {partial ? "None of the payouts that could be checked lists" : "No published payout lists"} this address. <a href="#/distributions">See all payouts</a> or <a href="#/sandbox">run one</a>.
            </p>
          </Notice>
        )}
        {result && result.followUps.length > 0 && (
          <p>
            Follow-up payouts have a list of their own. If one should include you, open it and load its report file:{" "}
            {result.followUps.map((id, i) => (
              <span key={String(id)}>
                {i > 0 && ", "}
                <a href={`#/d/${id}`}>payout {String(id)}</a>
              </span>
            ))}
            .
          </p>
        )}
        {result?.items.map((item) => <Row key={String(item.d.id)} item={item} holder={holder} />)}
        {forgotten.length > 0 && <Forgotten ids={forgotten} />}
        {result?.failed
          .filter((f) => !(f.error instanceof HistoryGapError))
          .map((f) => (
            <ErrorNotice key={String(f.id)} error={f.error} title={`Payout ${f.id} could not be checked`} />
          ))}
      </section>
    </>
  );
}

function Forgotten({ ids }: { ids: string[] }) {
  const one = ids.length === 1;
  return (
    <p className="quiet">
      Testnet no longer keeps the events of {one ? "payout " : "payouts "}
      {new Intl.ListFormat("en").formatToParts(ids).map((part) =>
        part.type === "element" ? (
          <a key={part.value} href={`#/d/${part.value}`}>
            {part.value}
          </a>
        ) : (
          part.value
        ),
      )}
      , so {one ? "its" : "their"} owners cannot be worked out here. Open {one ? "it" : "one"} and load its evidence file.
    </p>
  );
}

function Row({ item, holder }: { item: Item; holder: string }) {
  const { signer } = useWallet();
  const { d, status, money, list, index } = item;
  const leaf = list.leaves[index]!;
  return (
    <article className="claim">
      <h2>
        {formatMoney(leaf.amount, money)} from <a href={`#/d/${d.id}`}>payout{"\u00a0"}{String(d.id)}</a>
      </h2>
      {leaf.held && <p>Held: only this contract can collect it.</p>}
      {item.collected ? (
        <Notice tone="ok" title="Already collected" />
      ) : status !== "Open" ? (
        <p>
          Not collectable{status === "Expired" || status === "Reclaimed" ? "" : " yet"}: {statusLabel[status].toLowerCase()}.
        </p>
      ) : signer?.address !== holder ? (
        <p>
          Connect as <Address value={holder} /> to collect.
        </p>
      ) : (
        <Claim distribution={d} money={money} list={list} index={index} />
      )}
    </article>
  );
}
