/**
 * This script is the client of one check in a separate process. Node.js starts this file with no build step. The
 * arguments are the URL of the scripted server, the name of the transport, the limit in ms and the settle time in ms.
 * At the end, the script writes one line of JSON to the output.
 */
import { writeSync } from "node:fs";
import { startChildClient } from "./child-client.ts";

const [url, transport, limitText, settleText] = process.argv.slice(2);
if (url === undefined || transport === undefined) {
  writeSync(2, `The arguments are <url> <transport> <limit ms> <settle ms>, not ${JSON.stringify(process.argv.slice(2))}.\n`);
  process.exit(2);
}
const recordUncaught = startChildClient({ url, transport, limitMs: Number(limitText ?? "5000"), settleMs: Number(settleText ?? "1000") }, (records) => {
  // The write is synchronous, thus the line is whole.
  writeSync(1, `${JSON.stringify(records)}\n`);
  process.exit(0);
});
process.on("uncaughtException", (error) => recordUncaught("uncaughtException", error));
process.on("unhandledRejection", (reason) => recordUncaught("unhandledRejection", reason));
