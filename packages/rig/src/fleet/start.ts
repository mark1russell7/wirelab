/**
 * The start of the server group at the rung `kind`. `untilFleetServes` waits for the three pods and for the node ports of the
 * two Services. When the server group does not start, the error and the records of the cluster tell the state of each pod.
 *
 * In run 52648080109 of `rig.yml`, the node did not complete the sandbox of one pod of the server group for 30 s. Its two
 * siblings started at once. The events of the pod did not give the cause, so a failed start also records the journal of the node.
 */
import { errorMessage } from "@mark1russell7/text";
import { recordCluster } from "../kind/cluster-record.ts";
import { podLine, STATE_KINDS } from "../kind/cluster-state.ts";
import { kubectl, readClusterState, untilServed, type KindRoute } from "../kind/route.ts";
import { FLEET_APP } from "./objects.ts";

/** The name of the server group in the records of the cluster. */
export const FLEET_ARM = "fleet";

/** The arguments of the wait for the three pods. The limit is below the limit of 30 s of one kubectl command. */
const ROLLOUT = ["rollout", "status", `deployment/${FLEET_APP}`, "--timeout=25s"];

/** This function gives one line for each pod of the server group: its state, and what it waits for. */
async function fleetLines(kind: KindRoute): Promise<string> {
  try {
    const { pods } = await readClusterState(kind, STATE_KINDS);
    return pods.filter((one) => one.app === FLEET_APP).map((one) => podLine(one, new Date().toISOString())).join("; ");
  } catch (error) {
    return `The cluster gave no state: ${errorMessage(error)}`;
  }
}

/**
 * This function waits until the three pods of the server group are ready and each port of `ports` opens on `host`. A failed
 * start is an error with one line for each pod.
 *
 * A failed start gives two records. The first one has the state at the limit. Then the function waits one more time for
 * the pods, only for the second record. That record tells when the late pod started, and what its node did. The start
 * fails also when the pods are ready after that wait.
 */
export async function untilFleetServes(kind: KindRoute, host: string, ports: readonly number[], env: Readonly<Record<string, string | undefined>> = process.env): Promise<void> {
  const start = performance.now();
  try {
    kubectl(kind, ROLLOUT);
    // kube-proxy adds the rules of a Service some time after its pods are ready.
    for (const port of ports) await untilServed(host, port, 60_000);
  } catch (error) {
    const why = await fleetLines(kind);
    /** This function adds a record of the cluster for the step `cell` of the failed start. */
    const record = (cell: string): Promise<void> => recordCluster({ arm: FLEET_ARM, cell, ms: performance.now() - start, failure: errorMessage(error) }, env);
    await record("the start of the server group");
    try {
      kubectl(kind, ROLLOUT);
    } catch {
      // The second record has the state of the pods.
    }
    await record("the server group after its failed start");
    throw new Error(`The server group did not start. ${why}`, { cause: error });
  }
}
