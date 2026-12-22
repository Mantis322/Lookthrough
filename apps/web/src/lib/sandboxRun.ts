import { runScenario, type ScenarioEvent, type ScenarioResult, type ScenarioStep, type Snapshot } from "@lookthrough/core";
import { useSyncExternalStore } from "react";
import { client, testnet } from "./chain";
import { amountsOf, report } from "./distribution";
import { rememberNames } from "./knownNames";

export interface Run {
  running: boolean;
  steps: Partial<Record<ScenarioStep, ScenarioEvent>>;
  preview?: { snapshot: Snapshot; amounts: Map<string, bigint> };
  result?: ScenarioResult;
  /** secrets of the run's throwaway accounts, in memory only */
  people?: { name: "the issuer" | "Alice" | "Bob" | "Carol" | "the dollar bank"; secret: string }[];
  error?: unknown;
}

// lives outside React so that looking at another page does not lose a run in progress
let run: Run = { running: false, steps: {} };
const listeners = new Set<() => void>();
const set = (patch: Partial<Run>) => {
  run = { ...run, ...patch };
  listeners.forEach((notify) => notify());
};

const warn = (event: BeforeUnloadEvent) => event.preventDefault();

/** The run only says which step it is on, so the picture is computed here as soon as a snapshot is published. */
async function preview(id: bigint) {
  const computed = await report(await client().get(id));
  set({ preview: { snapshot: computed.snapshot, amounts: amountsOf(computed) } });
}

export async function start() {
  if (run.running) return;
  set({ running: true, steps: {}, preview: undefined, result: undefined, people: undefined, error: undefined });
  window.addEventListener("beforeunload", warn);
  let id: bigint | undefined;
  try {
    const result = await runScenario({
      network: testnet,
      onEvent(event) {
        const { alice, bob, carol, pool, vault, distributionId } = event.data ?? {};
        if (alice && bob && carol) rememberNames({ [alice]: "Alice", [bob]: "Bob", [carol]: "Carol" });
        if (pool && vault) rememberNames({ [pool]: "Blend pool", [vault]: "Vault" });
        if (distributionId) id = BigInt(distributionId);
        set({ steps: { ...run.steps, [event.step]: event } });
        // a failed preview is harmless: the finished run brings the same data
        if (event.step === "publish" && event.status === "done" && id !== undefined) preview(id).catch(() => undefined);
      },
    });
    const leaves = (JSON.parse(result.report) as { leaves: { holder: string; amount: string }[] }).leaves;
    const { issuer, alice, bob, carol, bank } = result.accounts;
    const people: Run["people"] = [
      { name: "the issuer", secret: issuer.secret },
      { name: "Alice", secret: alice.secret },
      { name: "Bob", secret: bob.secret },
      { name: "Carol", secret: carol.secret },
      { name: "the dollar bank", secret: bank.secret },
    ];
    set({ people, result, preview: { snapshot: result.snapshot, amounts: new Map(leaves.map((l) => [l.holder, BigInt(l.amount)])) } });
  } catch (error) {
    set({ error });
  } finally {
    window.removeEventListener("beforeunload", warn);
    set({ running: false });
  }
}

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

export const useSandboxRun = () => useSyncExternalStore(subscribe, () => run);
