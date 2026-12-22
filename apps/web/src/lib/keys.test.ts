import { expect, test } from "vitest";
import { keyFiles, readPublicKey, readSecretKey, testAccountFile } from "./keys";

test("key files round-trip and are not interchangeable", () => {
  const files = keyFiles(new Uint8Array(32).fill(7));
  expect(readSecretKey(files.secretFile).publicKey).toEqual(files.key.publicKey);
  expect(readPublicKey(files.publicFile)).toEqual(files.key.publicKey);
  expect(() => readSecretKey(files.publicFile)).toThrow(/secret key file/);
  expect(() => readPublicKey("nonsense")).toThrow(/key file/);
});

test("the test account file carries the address and the secret", () => {
  const file = testAccountFile("GABCDEF", "SXYZ");
  expect(file.name).toBe("lookthrough-test-account-GABC.txt");
  expect(file.text).toContain("Address: GABCDEF\nSecret key: SXYZ\n");
});
