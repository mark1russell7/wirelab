/**
 * The relay at the far end of the rung `fabric`. Some peers operate in the test process, and that process is not in the
 * fabric. The relay listens at the far address of the fabric on each port of `RELAY_PORTS`. It connects each client to
 * the same port of `RELAY_HOST`, the host of the test process.
 *
 * The relay is `startFaultProxy` with an empty plan, so it changes no byte. It operates in the network of the container
 * of the peers.
 */
import type { FaultPlan } from "@mark1russell7/rigor-chaos";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { portRange } from "../container/ports.ts";

/** The plan with no fault. */
const NO_FAULTS: FaultPlan = { format: "rigor-faults/1", seed: null, faults: [] };

const host = process.env["RELAY_HOST"] ?? "";
if (host === "") throw new Error("The relay needs the environment variable RELAY_HOST.");
const listen = process.env["RELAY_LISTEN"] ?? "0.0.0.0";
for (const port of portRange("RELAY_PORTS", process.env["RELAY_PORTS"] ?? "")) {
  await startFaultProxy({ target: { host, port }, plan: NO_FAULTS, protocol: "tcp", listen: { host: listen, port } });
}
// The start of the fabric waits for this line.
process.stdout.write("ready\n");
