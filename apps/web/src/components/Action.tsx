import { HistoryGapError } from "@lookthrough/core";
import { useState, type ReactNode } from "react";
import { formatUnits } from "../lib/amount";
import { describeError } from "../lib/errors";
import { testnet } from "../lib/chain";
import { useWallet } from "../wallet";
import { Loading, Notice, TxLink } from "./bits";

export interface Receipt {
  txHash: string;
  fee?: bigint;
}

export const Done = ({ title, txHash, fee }: Receipt & { title: string }) => (
  <Notice tone="ok" title={title}>
    <p>
      <TxLink hash={txHash} />. {fee !== undefined && <Fee stroops={fee} />}
    </p>
  </Notice>
);

interface Props {
  label: string;
  /** shown above the button for steps that cannot be undone */
  warning?: ReactNode;
  run(): Promise<Receipt>;
  /** given the receipt, the caller shows it: for actions that take their own button away */
  onDone?(sent: Receipt): void;
  silent?: boolean;
  disabled?: boolean;
  quiet?: boolean;
}

/** Seven decimals: a stroop is a ten-millionth of an XLM. */
export const Fee = ({ stroops }: { stroops: bigint }) => <>Fee charged: {formatUnits(stroops, 7)} XLM.</>;

/** A button that signs one transaction and reports how it went. */
export function Action({ label, warning, run, onDone, disabled, quiet, silent }: Props) {
  const [state, setState] = useState<{ busy?: boolean; txHash?: string; fee?: bigint; error?: unknown }>({});
  const { signer } = useWallet();

  async function start() {
    setState({ busy: true });
    try {
      const sent = await run();
      setState({ txHash: sent.txHash, fee: sent.fee });
      onDone?.(sent);
    } catch (error) {
      setState({ error });
    }
  }

  return (
    <div>
      {warning && <p className="quiet">{warning} Testnet only, unaudited contracts.</p>}
      <div className="actions">
        <button type="button" className={quiet ? "button-quiet" : "button"} disabled={disabled || state.busy} onClick={() => void start()}>
          {label}
        </button>
      </div>
      {state.busy && <Loading>Waiting for your signature and the network</Loading>}
      {state.txHash && !silent && <Done title="Done" txHash={state.txHash} fee={state.fee} />}
      {state.error !== undefined && <ErrorNotice error={state.error} address={signer?.address} title={`${label} did not go through`} />}
    </div>
  );
}

export function ErrorNotice({ error, title, address, retry }: { error: unknown; title: string; address?: string; retry?(): void }) {
  const message = describeError(error);
  // forgotten history is expected after a week, not something the visitor did wrong
  return (
    <Notice tone={error instanceof HistoryGapError ? "info" : "error"} title={title}>
      <p>{message}</p>
      {address && /Friendbot/.test(message) && (
        <p>
          <a href={`${testnet.friendbotUrl}/?addr=${address}`} target="_blank" rel="noreferrer">
            Fund this account with Friendbot
          </a>
        </p>
      )}
      {retry && (
        <p>
          <button type="button" className="button-quiet" onClick={retry}>
            Try again
          </button>
        </p>
      )}
    </Notice>
  );
}
