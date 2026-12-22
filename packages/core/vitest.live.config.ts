import { defineConfig } from "vitest/config";

// against real testnet, so not part of `npm test`
export default defineConfig({ test: { include: ["test/live/**/*.live.ts"], testTimeout: 60_000 } });
