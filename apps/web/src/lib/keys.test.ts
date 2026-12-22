import { expect, test } from "vitest";
import { keyFiles, readPublicKey, readSecretKey } from "./keys";

test("key files round-trip and are not interchangeable", () => {
  const files = keyFiles(new Uint8Array(32).fill(7));
  expect(readSecretKey(files.secretFile).publicKey).toEqual(files.key.publicKey);
  expect(readPublicKey(files.publicFile)).toEqual(files.key.publicKey);
  expect(() => readSecretKey(files.publicFile)).toThrow(/secret key file/);
  expect(() => readPublicKey("nonsense")).toThrow(/key file/);
});
