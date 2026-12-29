/**
 * The fault proxy of the rung `container`. The script `start-proxy.ts` starts this file with `node` in a container. The
 * file starts one proxy of `@mark1russell7/rigor-proxy` on each port of `PROXY_PORTS`. Each proxy applies the plan of
 * its port.
 *
 * The ports of `PROXY_PORTS` and of `PEER_PORTS` make pairs. Each proxy connects each client to the host `PEER_HOST`,
 * at the port of the peer of its pair only. Thus the client of one peer does not reach a different peer.
 *
 * A second group of pairs goes to the peers in a container of their own. `SCRIPT_PEER_HOST` is the host of that
 * container, and `SCRIPT_PROXY_PORTS` and `SCRIPT_PEER_PORTS` are its two ranges. With no `SCRIPT_PEER_HOST` the
 * proxy has only the first group. Each record of a connection has the host of its peer.
 *
 * The spec and the seeds of the plans, the faults and the summaries of the connections go to the folder `RECORDS` as
 * JSON. A plan is a function of the spec and its seed, so the records do not hold each fault of each plan.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { CONTAINER_SPEC, containerPlan, containerSeed } from "./plan.ts";
import { portPairs, type PortPair } from "./ports.ts";

/** This function gives the value of the environment variable `name`, or throws an error when it has no value. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`The fault proxy needs the environment variable ${name}.`);
  return value;
}

/** This function gives the targets of one group: the pairs of its two ranges, each with the host of the peers. */
function targetsOf(host: string, proxies: string, peers: string): (PortPair & { readonly host: string })[] {
  return portPairs(proxies, required(proxies), peers, required(peers)).map((pair) => ({ ...pair, host }));
}

const scriptHost = process.env["SCRIPT_PEER_HOST"] ?? "";
const targets = [
  ...targetsOf(required("PEER_HOST"), "PROXY_PORTS", "PEER_PORTS"),
  ...(scriptHost === "" ? [] : targetsOf(scriptHost, "SCRIPT_PROXY_PORTS", "SCRIPT_PEER_PORTS")),
];
const records = required("RECORDS");

/** This function adds `value` as one line of JSON to the file `name` of the records. */
const record = (name: string, value: unknown): void => {
  appendFileSync(join(records, name), `${JSON.stringify(value)}\n`);
};

const seeds = Object.fromEntries(targets.map(({ proxy }) => [String(proxy), containerSeed(proxy)]));
writeFileSync(join(records, "plans.json"), `${JSON.stringify({ spec: CONTAINER_SPEC, seeds }, null, 2)}\n`);
for (const { proxy, peer, host } of targets) {
  await startFaultProxy({
    target: { host, port: peer },
    plan: containerPlan(proxy),
    protocol: "http",
    listen: { host: "0.0.0.0", port: proxy },
    onFault: (fault) => record("faults.jsonl", { port: proxy, ...fault }),
    onClose: (summary) => record("connections.jsonl", { port: proxy, peer, peerHost: host, ...summary }),
  });
}
// The script start-proxy.ts waits for this line.
process.stdout.write("ready\n");
