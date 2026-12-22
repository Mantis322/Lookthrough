import { Address, MuxedAccount, StrKey } from "@stellar/stellar-sdk";

export interface Destination {
  to: string;
  /** the account or contract that ends up with the money; undefined for a muxed contract */
  base?: string;
}

/** Accounts, contracts and their muxed (M…, W…) forms. */
export function parseDestination(text: string): Destination {
  const to = text.trim();
  if (StrKey.isValidEd25519PublicKey(to) || StrKey.isValidContract(to)) return { to, base: to };
  if (StrKey.isValidMed25519PublicKey(to)) return { to, base: MuxedAccount.fromAddress(to, "0").baseAccount().accountId() };
  if (to.startsWith("W")) {
    try {
      new Address(to);
      return { to };
    } catch {
      // reported below
    }
  }
  throw new Error("Enter a Stellar address: G…, C…, or a muxed M… or W… address.");
}
