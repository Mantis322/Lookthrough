import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Address } from "../components/bits";
import { asError, assertTestnet, PASSPHRASE, walletSigner, type Signer } from "./signers";

export type { Signer };

/** The secret of a throwaway account lives only as long as the tab. */
const STORE = "lookthrough-throwaway";

/** The kit and its wallet modules are heavy, so they load on first use. */
let loading: Promise<typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit> | undefined;
function kit() {
  return (loading ??= Promise.all([
    import("@creit.tech/stellar-wallets-kit/sdk"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
    import("@creit.tech/stellar-wallets-kit/types"),
  ]).then(([{ StellarWalletsKit }, { defaultModules }, { Networks }]) => {
    StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET });
    return StellarWalletsKit;
  }));
}

interface Wallet {
  signer?: Signer;
  /** set when the signer is a throwaway testnet account kept in this tab */
  throwaway: boolean;
  /** opens the account dialog: connect when signed out, account details when signed in */
  open(): void;
  /** signs as an account whose secret the page already holds, such as one from a sandbox run */
  useSecret(secret: string): Promise<void>;
}

const WalletContext = createContext<Wallet | undefined>(undefined);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<{ signer: Signer; throwaway: boolean }>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  async function useSecret(secret: string) {
    const signer = (await import("./throwaway")).throwawaySigner(secret);
    sessionStorage.setItem(STORE, secret);
    setAccount({ signer, throwaway: true });
  }

  useEffect(() => {
    const secret = sessionStorage.getItem(STORE);
    if (secret) useSecret(secret).catch(() => sessionStorage.removeItem(STORE));
  }, []);

  async function attempt(label: string, work: () => Promise<void>, keepOpen = false) {
    setError("");
    setBusy(label);
    try {
      await work();
      if (!keepOpen) dialog.current?.close();
    } catch (e) {
      const { describeError } = await import("../lib/errors");
      setError(describeError(asError(e)));
    } finally {
      setBusy("");
    }
  }

  const connectWallet = () =>
    attempt("Waiting for your wallet", async () => {
      // the kit draws its own picker, which a modal dialog would cover
      dialog.current?.close();
      try {
        const wallet = await kit();
        const { address } = await wallet.authModal();
        await assertTestnet(wallet);
        sessionStorage.removeItem(STORE);
        setAccount({ signer: walletSigner(wallet, address), throwaway: false });
      } catch (e) {
        dialog.current?.showModal();
        throw e;
      }
    });

  // stays open so the visitor sees "Save key" before closing
  const createThrowaway = () =>
    attempt(
      "Creating the account and asking Friendbot to fund it",
      async () => {
        await useSecret(await (await import("./throwaway")).createThrowaway());
      },
      true,
    );

  const saveKey = (address: string) =>
    attempt(
      "Saving the key",
      async () => {
        const [{ download, testAccountFile }, { throwawaySigner }] = await Promise.all([import("../lib/keys"), import("./throwaway")]);
        const secret = sessionStorage.getItem(STORE);
        if (!secret || throwawaySigner(secret).address !== address) throw new Error("The key is no longer in this tab. Nothing was saved.");
        const file = testAccountFile(address, secret);
        download(file.name, file.text, "text/plain");
      },
      true,
    );

  async function disconnect() {
    sessionStorage.removeItem(STORE);
    if (account && !account.throwaway) await (await kit()).disconnect();
    setAccount(undefined);
    dialog.current?.close();
  }

  const value: Wallet = {
    signer: account?.signer,
    throwaway: account?.throwaway ?? false,
    open: () => {
      setError("");
      dialog.current?.showModal();
    },
    useSecret,
  };

  return (
    <WalletContext.Provider value={value}>
      {children}
      <dialog ref={dialog} aria-labelledby="account-title">
        <h2 id="account-title">{account ? "Your account" : "Connect"}</h2>
        {account ? (
          <>
            {account.throwaway ? (
              <>
                <p>Throwaway testnet account. Its secret stays in this tab and is gone when you close it or disconnect. Save the key to keep the account.</p>
                <p className="key-row">
                  <Address value={account.signer.address} keep={8} />
                  {/* focused on mount: the button that created the account is gone by then */}
                  <button type="button" className="copy" autoFocus onClick={() => void saveKey(account.signer.address)}>
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" />
                    </svg>
                    Save key
                  </button>
                </p>
              </>
            ) : (
              <p>
                Wallet account. <Address value={account.signer.address} keep={8} />
              </p>
            )}
            <div className="actions">
              <button type="button" className="button" onClick={() => void attempt("Disconnecting", disconnect)}>
                Disconnect
              </button>
              <button type="button" className="button-quiet" onClick={() => dialog.current?.close()}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="actions">
              <button type="button" className="button" disabled={busy !== ""} onClick={() => void connectWallet()}>
                Use a wallet
              </button>
              <button type="button" className="button-quiet" disabled={busy !== ""} onClick={() => void createThrowaway()}>
                Use a throwaway testnet account
              </button>
            </div>
            <p className="quiet">
              The throwaway account is made in your browser and funded by Friendbot, the testnet faucet. It is for testnet only, its secret is kept only
              in this tab, and it disappears when you close it unless you save its key.
            </p>
            <button type="button" className="button-quiet" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
          </>
        )}
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </WalletContext.Provider>
  );
}

export function useWallet(): Wallet {
  const wallet = useContext(WalletContext);
  if (!wallet) throw new Error("WalletProvider is missing");
  return wallet;
}
