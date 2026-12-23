/**
 * The probe of the class C055. A test suite reports a pass for a failure, or its result depends on another file. The
 * source cases scan the test files of one upstream commit. The replay cases run a small test file alone with
 * `node --test`, and read its exit code and its fail count.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C055";

/** The oracle of C055 is `exactValue` of `values.ts`: a scan finds no fault, and a failing test fails the run. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails. Each finding has a public upstream report. In MQTT.js `v5.16.1`, 5 test files
 * call `process.exit(0)` in an `after` hook. With that hook, a failing last test gives exit code 0 (F0123,
 * mqttjs/MQTT.js#2109). In `partysocket@1.3.0`, 2 test files bind port 50136 (F0071, cloudflare/partykit#447).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "mqtt/exit-hooks | last test of a file | test/node at 66a9708 (v5.16.1)": "F0123",
  "partysocket/test-ports | files in parallel | src/tests at 886022d (partysocket@1.3.0)": "F0071",
  "mqtt/exit-hook-replay | last test of a file | one file | after hook calls process.exit(0)": "F0123",
  "mqtt/exit-hook-replay | only test of a file | one file | after hook calls process.exit(0)": "F0123",
};

/**
 * The finding of each case of the suite runs (`suite-runs.ts`) that fails. At `v5.16.1`, the 5 files of F0123 hide the
 * added failure when they run alone, and also when they run with the other files.
 */
export const KNOWN_SUITE_RUNS: Readonly<Record<string, string>> = {
  "mqtt/suite-runs | last test of a file | one file | test/node at 66a9708 (v5.16.1)": "F0123",
  "mqtt/suite-runs | last test of a file | all files | test/node at 66a9708 (v5.16.1)": "F0123",
};
