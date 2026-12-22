import type { Snapshot } from "@lookthrough/core";
import { formatUnits, type Currency } from "./amount";

/** RFC 4180. Token symbols are chosen by strangers, so no cell may start a spreadsheet formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

interface Input {
  snapshot: Snapshot;
  leaves: { index: number; holder: string; amount: bigint }[];
  currency: Currency;
  /** collected leaf indexes; undefined when not loaded */
  spent?: Set<number>;
}

export function ownersCsv({ snapshot, leaves, currency, spent }: Input): string {
  const kinds = new Map(snapshot.intermediaries.map((i) => [i.address, i.kind]));
  const via = (path: string[]) => (path.length ? path.map((a) => `${kinds.get(a) ?? "contract"} ${a}`).join(" > ") : "directly");
  const leafOf = new Map(leaves.map((l) => [l.holder, l]));
  const rows = [["owner", "held_through", "payout", "token", "status"]];
  for (const o of snapshot.owners) {
    const leaf = leafOf.get(o.holder);
    if (!leaf?.amount) continue;
    const status = spent?.has(leaf.index) ? "collected" : o.held ? "held" : spent ? "not collected" : "unknown";
    rows.push([o.holder, o.routes.map((r) => via(r.path)).join("; "), formatUnits(leaf.amount, currency.decimals).replaceAll(",", ""), currency.symbol, status]);
  }
  // the byte order mark makes Excel read it as UTF-8
  return "\uFEFF" + rows.map((row) => row.map(cell).join(",") + "\r\n").join("");
}
