/**
 * The fault proxy of the rung `container`. The script `start-proxy.ts` starts this file with `node` in a container. The
 * file starts one proxy of `@mark1russell7/rigor-proxy` on each port of `PROXY_PORTS`. Each proxy connects each client
 * to the scripted peer at `PEER_HOST` and `PEER_PORT`, and applies the plan of its port. The plans, the faults and the
 * summaries of the connections go to the folder `RECORDS` as JSON.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { containerPlan } from "./plan.ts";
import { portOf, portRange } from "./ports.ts";

/** This function gives the value of the environment variable `name`, or throws an error when it has no value. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`The fault proxy needs the environment variable ${name}.`);
  return value;
}

const peerHost = required("PEER_HOST");
const peerPort = portOf("PEER_PORT", required("PEER_PORT"));
const ports = portRange("PROXY_PORTS", required("PROXY_PORTS"));
const records = required("RECORDS");

/** This function adds `value` as one line of JSON to the file `name` of the records. */
const record = (name: string, value: unknown): void => {
  appendFileSync(join(records, name), `${JSON.stringify(value)}\n`);
};

const plans = Object.fromEntries(ports.map((port) => [String(port), containerPlan(port)]));
writeFileSync(join(records, "plans.json"), `${JSON.stringify(plans, null, 2)}\n`);
for (const port of ports) {
  await startFaultProxy({
    target: { host: peerHost, port: peerPort },
    plan: containerPlan(port),
    protocol: "http",
    listen: { host: "0.0.0.0", port },
    onFault: (fault) => record("faults.jsonl", { port, ...fault }),
    onClose: (summary) => record("connections.jsonl", { port, ...summary }),
  });
}
// The script start-proxy.ts waits for this line.
process.stdout.write("ready\n");
