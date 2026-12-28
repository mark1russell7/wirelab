/**
 * The start of a client in a separate process. In the browser mode, `browser/run-child.ts` takes the place of this
 * module, and the client starts in its own page.
 */
import { fileURLToPath } from "node:url";
import { runToStop } from "@mark1russell7/rigor-testkit/stop";
import type { ChildRecords, ChildReport, ChildTimes } from "./child-client.ts";

/** The time in ms that the process of a client gets after its own limit. After that time, the harness stops it. */
const childMarginMs = 10_000;

/**
 * This function starts a client of one transport in a separate process, on the server at `url`. It gives the report
 * of the process. An uncaught error of the client stops only that process, not the worker of the test. `runToStop` of
 * `@mark1russell7/rigor-testkit` starts the process with no stop, and it stops a process that passes its time.
 */
export async function runChild(url: string, transport: { readonly name: string }, times: ChildTimes = {}): Promise<ChildReport> {
  const script = fileURLToPath(new URL("./child.ts", import.meta.url));
  const limitMs = times.limitMs ?? 5_000;
  const run = await runToStop({
    command: process.execPath,
    args: [script, url, transport.name, String(limitMs), String(times.settleMs ?? 1_000)],
    timeoutMs: limitMs + childMarginMs,
  });
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  let records: ChildRecords;
  try {
    records = JSON.parse(line) as ChildRecords;
  } catch {
    throw new Error(`The client process gave no report. The exit code is ${String(run.exit.code)}. The error output is: ${run.stderr}`);
  }
  return { ...records, code: run.exit.code, stderr: run.stderr };
}
