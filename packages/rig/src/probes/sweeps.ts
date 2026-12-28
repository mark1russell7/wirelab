/**
 * The runs of the sweep targets. A sweep gives one case of a class to each client of a table. Most clients pass, and a pass
 * closes the pair of the package and the class in `docs/class-sweep.json`. `sweep-known.ts` has the finding of each case
 * that fails.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The count of the targets that a sweep runs at the same time. */
const LANES = 4;

/**
 * This function starts the probe of the class `classId` on `targets` and gives each result, in the order of the targets.
 * `lanes` is the count of the targets that run at the same time. A sweep that reads a count of the process has one lane.
 */
export async function runSweep(classId: string, targets: readonly ValueTarget[], lanes: number = LANES): Promise<ValueResult[]> {
  const results: ValueResult[][] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let index = next++; index < targets.length; index = next++) {
      const target = targets[index];
      if (target !== undefined) results[index] = await runValueCases(classId, [target], exactValue);
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  return results.flat();
}
