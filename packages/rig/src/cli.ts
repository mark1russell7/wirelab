/**
 * This script is the command line of the rig. It starts the telemetry, one command of `rig-cli.ts`, and then the last
 * export.
 *
 * Use, in `packages/rig`:
 *
 * - `node src/cli.ts rig report check <report> --results @<report file>`
 * - `node src/cli.ts rig run check <folder of a run>`
 * - `node src/cli.ts rig pins update <folder of a run>...`
 * - `node src/cli.ts rig security check <class> <package>...`
 * - `node src/cli.ts rig arms reach <commit>`
 * - `node src/cli.ts rig sweep list [<package>] [--class <class>] [--state <state>]`
 * - `node src/cli.ts rig vm run <folder>`
 */
import { rigCli } from "./rig-cli.ts";
import { startTelemetry } from "./telemetry.ts";

const telemetry = await startTelemetry();
try {
  process.exitCode = await rigCli().run(process.argv.slice(2));
} finally {
  await telemetry.shutdown();
}
