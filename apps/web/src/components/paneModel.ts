import { allocate, compareStrings, type Snapshot } from "@lookthrough/core";

export type BlockKind = "wallet" | "blend-pool" | "vault" | "held" | "group";

export interface Block {
  key: string;
  kind: BlockKind;
  /** empty for a group */
  address: string;
  amount: bigint;
  /** how many owners a group stands for */
  count: number;
  children: Block[];
  /** for an owner: how they hold it, known from the route */
  role?: string;
}

export interface Placed {
  block: Block;
  depth: number;
  /** fractions of the total */
  top: number;
  height: number;
}

const MAX_SIBLINGS = 7;

/** Turns owners and their routes into the tree of who holds money through whom. */
/** A finished run opens its own pane once; a visitor who already looked through is left alone. */
export const autoOpens = (succeeded: boolean, wasOpened: boolean) => succeeded && !wasOpened;

export function buildBlocks(snapshot: Snapshot, amounts: Map<string, bigint>): Block[] {
  const kinds = new Map(snapshot.intermediaries.map((i) => [i.address, i.kind]));
  const roots: Block[] = [];
  for (const owner of snapshot.owners) {
    const amount = amounts.get(owner.holder);
    if (!amount) continue;
    // an owner reached by several routes gets its amount split the same way core splits units
    const parts = allocate(amount, owner.routes.map((r): [string, bigint] => [r.path.join(" "), r.units]));
    for (const [joined, part] of parts) {
      if (part === 0n) continue;
      let level = roots;
      let prefix = "";
      for (const address of joined ? joined.split(" ") : []) {
        prefix += `/${address}`;
        let node = level.find((b) => b.key === prefix);
        if (!node) {
          node = { key: prefix, kind: kinds.get(address) === "vault" ? "vault" : "blend-pool", address, amount: 0n, count: 0, children: [] };
          level.push(node);
        }
        node.amount += part;
        level = node.children;
      }
      const via = joined ? kinds.get(joined.split(" ").at(-1)!) : undefined;
      level.push({
        role: via === "vault" ? "Vault depositor" : via ? "Pool lender" : "Direct holder",
        key: `${prefix}/${owner.holder}`,
        kind: owner.held ? "held" : "wallet",
        address: owner.holder,
        amount: part,
        count: 1,
        children: [],
      });
    }
  }
  return arrange(roots);
}

/** Direct owners first, then contracts, largest first; the long tail becomes one block. */
function arrange(blocks: Block[]): Block[] {
  const order = (a: Block, b: Block) =>
    Number(a.children.length > 0) - Number(b.children.length > 0) ||
    (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : compareStrings(a.key, b.key));
  for (const block of blocks) block.children = arrange(block.children);
  const sorted = [...blocks].sort(order);
  // held owners stay visible so their hatching is never hidden inside a group
  const plain = sorted.filter((b) => b.kind === "wallet");
  if (plain.length <= MAX_SIBLINGS) return sorted;
  const tail = plain.slice(MAX_SIBLINGS - 1);
  const rest = sorted.filter((b) => !tail.includes(b));
  const group: Block = {
    key: `${tail[0]!.key}+group`,
    kind: "group",
    address: "",
    amount: tail.reduce((sum, b) => sum + b.amount, 0n),
    count: tail.length,
    children: [],
  };
  const firstContract = rest.findIndex((b) => b.children.length > 0);
  rest.splice(firstContract < 0 ? rest.length : firstContract, 0, group);
  return rest;
}

export function placeBlocks(roots: Block[]): Placed[] {
  const total = sumAmounts(roots);
  const placed: Placed[] = [];
  const walk = (blocks: Block[], depth: number, start: bigint) => {
    let offset = start;
    for (const block of blocks) {
      // ratios in parts per million: enough for pixels, safe for any i128
      const ratio = (v: bigint) => Number((v * 1_000_000n) / total) / 1_000_000;
      placed.push({ block, depth, top: ratio(offset), height: ratio(block.amount) });
      walk(block.children, depth + 1, offset);
      offset += block.amount;
    }
  };
  walk(roots, 0, 0n);
  return placed;
}

export const sumAmounts = (blocks: Block[]): bigint => blocks.reduce((sum, b) => sum + b.amount, 0n);

/** Money that has reached an owner when levels up to `revealed` are visible; the rest sits in contracts. */
export function reached(blocks: Block[], revealed: number, depth = 0): bigint {
  if (depth > revealed) return 0n;
  return blocks.reduce((sum, b) => {
    if (b.children.length) return sum + reached(b.children, revealed, depth + 1);
    return sum + (b.kind === "held" ? 0n : b.amount);
  }, 0n);
}

/** Label tops that keep their block's order and never overlap. */
export function spreadLabels(wanted: number[], labelHeight: number, total: number): number[] {
  const tops: number[] = [];
  for (const y of wanted) tops.push(Math.max(y, tops.length ? tops[tops.length - 1]! + labelHeight : 0));
  for (let i = tops.length - 1, max = total - labelHeight; i >= 0; i--, max -= labelHeight) tops[i] = Math.max(0, Math.min(tops[i]!, max));
  return tops;
}
