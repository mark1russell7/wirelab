import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureChecks } from "../check-capture.ts";
import type { ArmRecord } from "../fabric/arms.ts";
import type { Docker } from "../fabric/nodes.ts";
import { checkVm, isGuest, openRigVm, readVm, requireGuest, runVmRung, VM_FACTS_FILE, VM_FACTS_FORMAT, VM_NETWORK, type VmFacts } from "./vm.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rig-vm-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const RECORD: ArmRecord = { class: "C001", passed: 1, failures: [], found: 1, quiet: 1, controls: 0, crossed: 1, bytes: 9, around: [] };
const FACTS: VmFacts = { format: VM_FACTS_FORMAT, host: { kernel: "6.18.60", hz: 1000, vendor: "QEMU" }, bytesToNear: 10, exit: 0 };

/** This function gives a log with the name of its container. */
const fakeLog = (name: string): Promise<string> => Promise.resolve(`the log of ${name}`);

/** This function gives a docker that keeps its calls. It fails at the first call for which `fails` gives true. */
function fakeDocker(fails: (call: string) => boolean = () => false): { readonly docker: Docker; readonly calls: string[] } {
  const calls: string[] = [];
  const docker: Docker = (...args) => {
    const call = args.join(" ");
    calls.push(call);
    if (fails(call)) return Promise.reject(new Error(`no ${args[0] ?? ""}`));
    if (args[0] === "logs") return Promise.resolve(args[1] === "rig-vm-far" ? JSON.stringify({ port: 9190 }) : "ready");
    return Promise.resolve(call.endsWith("rx_bytes") ? "42\n" : "");
  };
  return { docker, calls };
}

describe("the start of the rung vm", () => {
  it("makes the bridge before the ends, and removes the containers before the bridge when a container does not start", async () => {
    const { docker, calls } = fakeDocker((call) => call.includes("--name rig-vm-far"));
    await expect(openRigVm("/repo", folder, docker, fakeLog)).rejects.toThrow("no run");
    // A start that failed keeps the logs, so that a person can find its cause.
    expect(readFileSync(join(folder, "rig-vm-near.log"), "utf8")).toBe("the log of rig-vm-near");
    expect(calls[0]).toBe(`network create --subnet ${VM_NETWORK.subnet} --gateway ${VM_NETWORK.gateway} ${VM_NETWORK.name}`);
    expect(calls[1]).toContain("--name rig-vm-near --volume /repo:/work:ro");
    expect(calls[1]).toContain(`--network ${VM_NETWORK.name} --ip ${VM_NETWORK.near}`);
    expect(calls[2]).toContain(`--network ${VM_NETWORK.name} --ip ${VM_NETWORK.far}`);
    expect(calls.slice(3).map((call) => call.split(" ").slice(0, 2).join(" "))).toEqual(["rm --force", "network rm"]);
  });

  it("gives the lanes at the far end and the count of the near end", async () => {
    const { docker, calls } = fakeDocker();
    const rung = await openRigVm("/repo", folder, docker, fakeLog);
    expect(rung.lanes.length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.includes("fault-proxy.ts"))).toHaveLength(rung.lanes.length);
    // The relay brings the bytes of a peer in the test process. That process is at the gateway of the bridge.
    expect(calls.find((call) => call.includes("fabric/relay.ts"))).toContain(`RELAY_HOST=${VM_NETWORK.gateway}`);
    expect(await rung.bytesToNear()).toBe(42);
    await rung.close();
    expect(calls.at(-1)).toBe(`network rm ${VM_NETWORK.name}`);
  });

  it("has a span with the outcome of the start", async () => {
    const capture = captureChecks();
    try {
      await expect(openRigVm("/repo", folder, fakeDocker(() => true).docker, fakeLog)).rejects.toThrow("no network");
      const span = (await capture.telemetry.spans()).find((one) => one.name.endsWith("vm-start"));
      expect(span?.attributes).toMatchObject({ "rig.rung": "vm", "rig.check.outcome": "error" });
    } finally {
      await capture.end();
    }
  });
});

describe("the machine of the rung vm", () => {
  it("must be a guest of the network labs, and not another guest of QEMU", () => {
    expect(() => {
      requireGuest({ vendor: "QEMU" }, { VM_OUT: "/out" });
    }).not.toThrow();
    expect(() => {
      requireGuest({ vendor: "QEMU" }, {});
    }).toThrow("no variable VM_OUT");
    for (const vendor of ["Microsoft Corporation", null]) {
      expect(() => {
        requireGuest({ vendor }, { VM_OUT: "/out" });
      }).toThrow("only in a guest of QEMU");
    }
  });
});

describe("the folder of a run", () => {
  it("has no record of an earlier run, because the records of two runs mix", async () => {
    writeFileSync(join(folder, VM_FACTS_FILE), JSON.stringify(FACTS));
    await expect(runVmRung({ classes: ["C001"], workspace: "/repo", folder, limitMs: 1 })).rejects.toThrow("is not empty");
  });

  it("gives a span and an error record when the run refuses its folder", async () => {
    writeFileSync(join(folder, VM_FACTS_FILE), JSON.stringify(FACTS));
    const capture = captureChecks();
    try {
      await expect(runVmRung({ classes: ["C001"], workspace: "/repo", folder, limitMs: 1 })).rejects.toThrow("is not empty");
      const span = (await capture.telemetry.spans()).find((one) => one.name.endsWith("vm-run"));
      expect(span?.attributes).toMatchObject({ "rig.rung": "vm", "rig.arms.classes": 1, "rig.check.outcome": "error" });
      expect((await capture.telemetry.logRecords()).length).toBeGreaterThan(0);
    } finally {
      await capture.end();
    }
  });
});

describe("the record of the rung vm", () => {
  it("is good for a guest whose kernel counted more bytes than the proxies", () => {
    expect(checkVm({ facts: FACTS, records: [RECORD] })).toMatchObject({ problems: [] });
    expect([isGuest({ vendor: "QEMU" }), isGuest({ vendor: "Microsoft Corporation" }), isGuest({ vendor: null })]).toEqual([true, false, false]);
  });

  it.each<[string, Partial<VmFacts>]>([
    ["no-guest", { host: { ...FACTS.host, vendor: "Microsoft Corporation" } }],
    ["uncounted-bytes", { bytesToNear: 9 }],
    ["failed-run", { exit: 1 }],
  ])("has the problem %s for facts with only that fault", (kind, fault) => {
    expect(checkVm({ facts: { ...FACTS, ...fault }, records: [RECORD] }).problems.map((one) => [one.class, one.kind])).toEqual([["all", kind]]);
  });

  it("has a problem when the run stopped before its end, and the problems of each class", () => {
    expect(checkVm(readVm(folder, ["C001"])).problems.map((one) => `${one.class} ${one.kind}`)).toEqual(["all no-facts", "C001 no-run", "C001 no-planted-bug", "C001 not-quiet", "C001 no-crossing"]);
  });

  it("comes from the folder of the run, and a file of a different format is refused", () => {
    writeFileSync(join(folder, VM_FACTS_FILE), JSON.stringify(FACTS));
    expect(readVm(folder, ["C001"]).facts).toEqual(FACTS);
    writeFileSync(join(folder, VM_FACTS_FILE), JSON.stringify({ ...FACTS, format: "wirelab-vm-run/2" }));
    expect(() => readVm(folder, ["C001"])).toThrow("wirelab-vm-run/2");
  });

  it("has a span, a count of the problems by kind and an error record", async () => {
    const capture = captureChecks();
    try {
      const { failure } = checkVm({ facts: { ...FACTS, exit: 1 }, records: [{ ...RECORD, found: 0 }] });
      expect(failure?.error.message).toContain("C001 no-planted-bug");
      const span = (await capture.telemetry.spans()).find((one) => one.name === "rig.check vm-arms");
      expect(span?.attributes).toMatchObject({ "rig.rung": "vm", "rig.arms.classes": 1, "rig.check.problem_count": 2, "rig.check.outcome": "problems" });
      expect(failure?.record.traceId).toBe(span?.spanContext().traceId);
      expect(await capture.problemCounts()).toEqual({ "vm-arms failed-run": 1, "vm-arms no-planted-bug": 1 });
    } finally {
      await capture.end();
    }
  });
});
