/**
 * The rung `vm`. The client, the fault proxies and the peers operate in a guest of QEMU with a kernel of its own. The
 * guest comes from the network labs. Their reusable workflow `vm-run.yml` of `metrograph-labs/systems` builds the pinned
 * kernel and the disk. It then starts one command in the guest: `rig vm run` (`procedures.ts`).
 *
 * In the guest, the two ends are two containers on a bridge. The near end has the fault proxies of the lanes, and the
 * far end has the peers (`../fabric/nodes.ts`). Thus the kernel of the guest carries each byte of a reply through its
 * sockets and its bridge.
 *
 * `runVmRung` starts the container arm of each class on this route and writes the facts of the run. `checkVm` examines
 * them. A record from a machine that is not a guest is no proof, so it has the problem `no-guest`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readHost, type Host } from "@mark1russell7/harness";
import { errorMessage } from "@mark1russell7/text";
import { observeCheck, observeWork, type CheckResult } from "../check-telemetry.ts";
import { ARM_PROBLEM_KINDS, armProblems, readArms, runArms, RungArmsError, type ArmRecord } from "../fabric/arms.ts";
import { CONTROL_PORT, laneRoutes, type Lane } from "../fabric/lanes.ts";
import { hostDocker, hostDockerLog, rungNodes, type Docker, type DockerLog } from "../fabric/nodes.ts";

/** The bridge between the two ends, with the address of each end. The gateway is the address of the machine on the bridge. */
export const VM_NETWORK = { name: "rig-vm", subnet: "172.30.77.0/24", gateway: "172.30.77.1", near: "172.30.77.2", far: "172.30.77.3" } as const;

/** The system vendor that QEMU gives to its guests. */
const GUEST_VENDOR = "QEMU";

/** The name of the file of the facts of a run, in its folder. */
export const VM_FACTS_FILE = "vm.json";

/** The format of the facts of a run. */
export const VM_FACTS_FORMAT = "wirelab-vm-run/1";

/** The facts of a run that are not of one class. */
export interface VmFacts {
  readonly format: typeof VM_FACTS_FORMAT;
  /** The machine of the run: its kernel, its timer frequency and its system vendor. */
  readonly host: Pick<Host, "kernel" | "hz" | "vendor">;
  /** The release of the kernel that each end of the route sees. */
  readonly endKernels: string[];
  /** The count of the bytes that the interface of the near end received during the arms, by the counter of the kernel. */
  readonly bytesToNear: number;
  /** The exit code of the test run of the arms. */
  readonly exit: number;
}

/** This function tells if the machine `host` is a guest of QEMU. */
export const isGuest = (host: Pick<Host, "vendor">): boolean => host.vendor === GUEST_VENDOR;

/** The variable that the network labs give to the command in their guest. Another guest of QEMU does not have it. */
export const GUEST_VARIABLE = "VM_OUT";

/** This function refuses a machine that is not a guest of the network labs. A computer that is a guest of QEMU is refused too. */
export function requireGuest(host: Pick<Host, "vendor">, env: Readonly<Record<string, string | undefined>>): void {
  if (!isGuest(host)) throw new Error(`The rung vm operates only in a guest of ${GUEST_VENDOR}. The system vendor of this machine is ${host.vendor ?? "not known"}.`);
  if (env[GUEST_VARIABLE] === undefined) throw new Error(`The rung vm operates only in a guest of the network labs. This machine has no variable ${GUEST_VARIABLE}.`);
}

/** The open rung. */
export interface RigVm {
  readonly lanes: readonly Lane[];
  /** This function gives the release of the kernel that each end of the route sees. */
  endKernels(): Promise<string[]>;
  /** This function gives the count of the bytes that the interface of the near end received. */
  bytesToNear(): Promise<number>;
  /** This function writes the logs of the containers to the folder of the records, and removes the containers and the bridge. */
  close(): Promise<void>;
}

/**
 * This function opens the route of the rung on the Docker of this machine. `workspace` is the folder of the repository,
 * and `folder` gets the records of the lanes. An error during the start writes the logs and removes the parts that the
 * start made.
 */
export function openRigVm(workspace: string, folder: string, docker: Docker = hostDocker, logOf: DockerLog = hostDockerLog): Promise<RigVm> {
  return observeWork("vm-start", { "rig.rung": "vm" }, async () => {
    const nodes = rungNodes("vm", workspace, docker, logOf);
    const close = async (): Promise<void> => {
      await nodes.writeLogs(folder);
      await nodes.remove();
      await docker("network", "rm", VM_NETWORK.name).catch(errorMessage);
    };
    const onBridge = (address: string): string[] => ["--network", VM_NETWORK.name, "--ip", address];
    try {
      await docker("network", "create", "--subnet", VM_NETWORK.subnet, "--gateway", VM_NETWORK.gateway, VM_NETWORK.name);
      await nodes.startEnds(onBridge(VM_NETWORK.near), onBridge(VM_NETWORK.far));
      const lanes = laneRoutes({ proxyHost: VM_NETWORK.near, control: `http://${VM_NETWORK.far}:${String(CONTROL_PORT)}`, peerHost: VM_NETWORK.far, folder });
      await nodes.startLanes(lanes, VM_NETWORK.far, VM_NETWORK.gateway);
      await nodes.untilListening();
      return {
        lanes,
        endKernels: async () => [(await docker("exec", nodes.near, "uname", "-r")).trim(), (await docker("exec", nodes.far, "uname", "-r")).trim()],
        bytesToNear: async () => Number(await docker("exec", nodes.near, "cat", "/sys/class/net/eth0/statistics/rx_bytes")),
        close,
      };
    } catch (error) {
      await close();
      throw error;
    }
  });
}

/** The options of `runVmRung`. */
export interface VmRun {
  readonly classes: readonly string[];
  /** The folder of the repository. */
  readonly workspace: string;
  /** The folder of the records of the run. It is new or empty, because the records of two runs in one folder mix. */
  readonly folder: string;
  /** The limit of all arms in ms. */
  readonly limitMs: number;
}

/** This function opens the rung, starts the arm of each class, and writes the facts of the run to its folder. It does not examine them. */
export async function runVmRung({ classes, workspace, folder: given, limitMs }: VmRun): Promise<void> {
  // Docker and the test run of the arms each need the full path.
  const folder = resolve(given);
  mkdirSync(folder, { recursive: true });
  if (readdirSync(folder).length > 0) throw new Error(`The folder ${folder} is not empty. A run needs a folder with no record of an earlier run.`);
  const rung = await openRigVm(workspace, folder);
  try {
    const before = await rung.bytesToNear();
    const exit = await runArms({ rung: "vm", classes, lanes: rung.lanes, folder, limitMs });
    const { kernel, hz, vendor } = readHost();
    const facts: VmFacts = { format: VM_FACTS_FORMAT, host: { kernel, hz, vendor }, endKernels: await rung.endKernels(), bytesToNear: (await rung.bytesToNear()) - before, exit };
    writeFileSync(join(folder, VM_FACTS_FILE), `${JSON.stringify(facts, null, 2)}\n`);
  } finally {
    await rung.close();
  }
}

/** The kinds of a problem at the rung `vm`: the kinds of a class, and the kinds of the run. */
export const VM_PROBLEM_KINDS: readonly [...typeof ARM_PROBLEM_KINDS, "no-facts", "no-guest", "other-kernel", "uncounted-bytes", "failed-run"] = [
  ...ARM_PROBLEM_KINDS,
  "no-facts",
  "no-guest",
  "other-kernel",
  "uncounted-bytes",
  "failed-run",
];

/** One problem at the rung `vm`. A problem of the run has the text `all` as its class. */
export interface VmProblem {
  readonly class: string;
  readonly kind: (typeof VM_PROBLEM_KINDS)[number];
  readonly text: string;
}

/** The record of a run: its facts, and the record of each class. A run that stopped before its end has no facts. */
export interface VmRecord {
  readonly facts?: VmFacts | undefined;
  readonly records: ArmRecord[];
}

/** This function reads the record of a run from its folder. The folder can come from a downloaded artifact. */
export function readVm(folder: string, classes: readonly string[]): VmRecord {
  const file = join(folder, VM_FACTS_FILE);
  const records = readArms(folder, classes, VM_NETWORK.far);
  if (!existsSync(file)) return { records };
  const facts = JSON.parse(readFileSync(file, "utf8")) as VmFacts;
  if (facts.format !== VM_FACTS_FORMAT) throw new Error(`The file ${file} has the format ${String(facts.format)}, and not ${VM_FACTS_FORMAT}.`);
  return { facts, records };
}

/** This function gives the problems of the facts of a run. `bytes` is the count of the bytes in the records of the proxies. */
function factProblems(facts: VmFacts | undefined, bytes: number): VmProblem[] {
  if (facts === undefined) return [{ class: "all", kind: "no-facts", text: `the run has no file ${VM_FACTS_FILE}, so it stopped before its end` }];
  const { host, endKernels, bytesToNear, exit } = facts;
  const found: [boolean, VmProblem["kind"], string][] = [
    [!isGuest(host), "no-guest", `the system vendor of the machine is ${host.vendor ?? "not known"}, and not ${GUEST_VENDOR}`],
    [
      endKernels.length === 0 || endKernels.some((one) => one !== host.kernel),
      "other-kernel",
      `the ends of the route see the kernels ${endKernels.join(", ") || "(none)"}, and the kernel of the machine is ${host.kernel ?? "not known"}`,
    ],
    // The records of the proxies and the counter of the kernel are two different witnesses.
    [bytesToNear <= bytes, "uncounted-bytes", `the kernel counted ${String(bytesToNear)} bytes, and the records of the proxies have ${String(bytes)}`],
    [exit !== 0, "failed-run", `the test run of the arms has the exit code ${String(exit)}`],
  ];
  return found.filter(([bad]) => bad).map(([, kind, text]) => ({ class: "all", kind, text }));
}

/** This function checks the record of a run. It has a span, a duration, a count of the problems by kind and one error record. */
export function checkVm({ facts, records }: VmRecord): CheckResult<VmProblem, RungArmsError<VmProblem>> {
  return observeCheck<VmProblem, RungArmsError<VmProblem>>({
    name: "vm-arms",
    attributes: { "rig.rung": "vm", "rig.arms.classes": records.length },
    find: () => [...factProblems(facts, records.reduce((sum, one) => sum + one.bytes, 0)), ...records.flatMap(armProblems)],
    kindOf: (one) => one.kind,
    errorOf: (problems) => new RungArmsError("vm", problems),
  });
}
