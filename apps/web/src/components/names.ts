import { shorten } from "../lib/text";
import type { Block, BlockKind } from "./paneModel";

export const kindWord: Record<BlockKind, string> = {
  wallet: "Wallet",
  "blend-pool": "Blend pool",
  vault: "Vault",
  held: "Held",
  group: "Owners",
};

export type Names = Readonly<Record<string, string>>;

export function blockName(block: Block, names: Names): string {
  if (block.kind === "group") return `${block.count} more owners`;
  const known = names[block.address];
  if (known) return known;
  if (block.kind === "wallet") return shorten(block.address);
  return `${block.kind === "held" ? "Held contract" : kindWord[block.kind]} ${shorten(block.address)}`;
}
