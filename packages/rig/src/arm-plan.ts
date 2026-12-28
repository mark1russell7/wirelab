/**
 * The plan job of the workflow `rig-arms.yml` starts this file with `node`, in the root of the repository. The argument
 * is the commit before the change. The file writes the line `matrix=<rows>` of the arm jobs of the change (`planOf`), and it
 * writes each reached arm with its paths to stderr. The line `smoke=true` tells that the rows are only the smoke run.
 * The job has no install, so the file uses only `arm-change.ts`, which has the same limit.
 *
 * The environment variable `LOCK_READER` names the file of the entry `/lockfile` of `@mark1russell7/package-id`, which
 * the job installs (`ChangeInput.lockReader`).
 */
import { reachOfChange } from "./arm-change.ts";

const base = process.argv[2];
if (base === undefined || base === "") throw new Error("Give the commit before the change as the argument.");

const { total, reach, plan, notes } = await reachOfChange({ root: process.cwd(), base, lockReader: process.env["LOCK_READER"] ?? "" });
for (const note of notes) process.stderr.write(`${note}\n`);
for (const [id, paths] of reach) process.stderr.write(`${id}: ${paths.join(", ")}\n`);
process.stderr.write(`The change reaches ${String(reach.size)} of ${String(total)} arms.\n`);
if (plan.smoke) process.stderr.write(`Only inputs of the install reach the arms, so the smoke run keeps the arm ${plan.rows[0]?.id ?? "(none)"}.\n`);
process.stdout.write(`matrix=${JSON.stringify(plan.rows)}\nsmoke=${String(plan.smoke)}\n`);
