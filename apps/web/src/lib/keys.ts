import { generateAttestorKey, type AttestorKey } from "@lookthrough/core";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

export const PUBLIC_KEY_BYTES = 1952;

const SECRET_KEY_BYTES = 4032;

/** Same file format as the CLI's `attestor-key`; the public file is what an issuer registers. */
export function keyFiles(seed?: Uint8Array) {
  const key = generateAttestorKey(seed);
  const shared = { algorithm: "ML-DSA-65", publicKey: bytesToHex(key.publicKey) };
  return {
    key,
    secretFile: JSON.stringify({ ...shared, secretKey: bytesToHex(key.secretKey) }),
    publicFile: JSON.stringify(shared),
  };
}

function fields(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch {
    // reported below
  }
  throw new Error("This is not a Lookthrough key file.");
}

const hex = (value: unknown, length: number): Uint8Array => {
  if (typeof value !== "string" || !new RegExp(`^[0-9a-f]{${length * 2}}$`).test(value)) throw new Error("The key file is damaged or not a key file.");
  return hexToBytes(value);
};

export const readPublicKey = (text: string): Uint8Array => hex(fields(text).publicKey, PUBLIC_KEY_BYTES);

export function readSecretKey(text: string): AttestorKey {
  const file = fields(text);
  if (file.secretKey === undefined) throw new Error("Load the secret key file, not the public one.");
  return { publicKey: hex(file.publicKey, PUBLIC_KEY_BYTES), secretKey: hex(file.secretKey, SECRET_KEY_BYTES) };
}

export function testAccountFile(address: string, secret: string) {
  return {
    name: `lookthrough-test-account-${address.slice(0, 4)}.txt`,
    text: `Lookthrough test account (Stellar testnet)

Address: ${address}
Secret key: ${secret}

To use it again, import the secret key into a Stellar wallet such as Varial and switch the wallet to testnet.
Anyone with this key controls the account. Never send real money to it.
`,
  };
}

export function download(name: string, text: string, type = "application/json"): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}
