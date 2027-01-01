import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readHost } from "@mark1russell7/harness";
import { currentArm } from "../arms.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { checkVm, isGuest, readVm, runVmRung } from "./vm.ts";

/**
 * The start of the rung `vm` on the Docker of the runner, with one class. This test holds the parts that need no guest:
 * the bridge, the two ends, the lanes, the count of the kernel and the removal. It is no proof of the rung, because the
 * runner is not a guest. Thus the check of the record must give the problem `no-guest` and no other problem.
 *
 * The job `container` of the workflow `rig.yml` starts this file, and it keeps the records in the folder `vm`.
 */
const route = containerRouteOf(process.env);
const operates = route !== undefined && currentArm(process.env) === undefined && wireRungOf() === "container" && !isGuest(readHost());

describe.runIf(operates)("the route of the rung vm on a runner", () => {
  it("brings the bytes of an arm across the bridge, and its record is no proof of the rung", async () => {
    const folder = join(route?.records ?? "", "vm");
    await runVmRung({ classes: ["C017"], workspace: fileURLToPath(new URL("../../../..", import.meta.url)), folder, limitMs: 90_000 });
    const record = readVm(folder, ["C017"]);
    expect(record.records[0]?.bytes).toBeGreaterThan(0);
    expect(checkVm(record).problems.map((one) => `${one.class} ${one.kind}`)).toEqual(["all no-guest"]);
  }, 240_000);
});
