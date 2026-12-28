/**
 * The reports of the probes: each run of the rig writes its results as JSON for the workflow artifacts. Each report
 * then goes through the gate of the outcome pins (`outcome-pins.ts`).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { holdOutcomePins } from "./outcome-pins.ts";

/**
 * This function writes `results` to the file of the environment variable `RIG_REPORT`, with the suffix `name`. It
 * writes no file when the variable has no value. Then it starts the gate of the outcome pins on the report `name`,
 * also when the variable has no value. A fail whose outcome does not agree with its pin stops the caller with an
 * `OutcomePinError`.
 */
export function writeReport(results: readonly unknown[], name: string): void {
  const report = process.env["RIG_REPORT"];
  if (report !== undefined) {
    const file = report.replace(/.json$/, () => `-${name}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  }
  holdOutcomePins(name, results.filter((one): one is object => typeof one === "object" && one !== null));
}
