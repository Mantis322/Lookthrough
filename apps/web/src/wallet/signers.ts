export const PASSPHRASE = "Test SDF Network ; September 2015";

export interface Signer {
  address: string;
  signTransaction(xdr: string, options?: { networkPassphrase?: string }): Promise<string>;
}

/** The part of the wallet kit a signer needs, so it can be stubbed in tests. */
export interface KitLike {
  getNetwork(): Promise<{ networkPassphrase: string }>;
  signTransaction(xdr: string, options: { networkPassphrase: string; address: string }): Promise<{ signedTxXdr: string }>;
}

/** Wallets reject with plain objects, not Errors. */
export const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error((error as { message?: string })?.message ?? "The wallet did not answer.");

export async function assertTestnet(kit: KitLike): Promise<void> {
  // not every wallet can report its network; those that cannot are caught by the signature check on submit
  const network = await kit.getNetwork().catch(() => undefined);
  if (network && network.networkPassphrase !== PASSPHRASE) {
    throw new Error("Your wallet is on another network. Switch it to Testnet and try again.");
  }
}

export function walletSigner(kit: KitLike, address: string): Signer {
  return {
    address,
    async signTransaction(xdr, options) {
      await assertTestnet(kit);
      try {
        const signed = await kit.signTransaction(xdr, { networkPassphrase: options?.networkPassphrase ?? PASSPHRASE, address });
        return signed.signedTxXdr;
      } catch (error) {
        throw asError(error);
      }
    },
  };
}
