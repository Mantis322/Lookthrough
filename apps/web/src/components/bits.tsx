import { useState, type ReactNode } from "react";
import { shorten } from "../lib/text";

export const explorer = (kind: "tx" | "contract" | "account", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

/** `copied` stays true for a moment, to say so on the button. */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return { copied, copy };
}

export function Address({ value, keep = 4 }: { value: string; keep?: number }) {
  const { copied, copy } = useCopy();
  // the example on the overview page has names, not addresses
  if (value.length < 56) return null;
  return (
    <span className="address">
      <span title={value}>{shorten(value, keep)}</span>
      <button
        type="button"
        className="copy"
        aria-label={`Copy ${value}`}
        onClick={() => copy(value)}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  return (
    <a href={explorer("tx", hash)} target="_blank" rel="noreferrer">
      {children ?? `Transaction ${shorten(hash)}`}
    </a>
  );
}

const icons = {
  ok: "M3 8.5l3.2 3.2L13 4.8",
  error: "M4 4l8 8M12 4l-8 8",
  info: "M8 7.2v5M8 3.6v.2",
};

export function Notice({ tone, title, children }: { tone: keyof typeof icons; title: string; children?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={icons[tone]} />
      </svg>
      <div>
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <p className="loading" role="status">
      {children}
    </p>
  );
}
