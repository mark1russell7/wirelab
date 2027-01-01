import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readHost } from "@mark1russell7/harness";
import { currentArm } from "../arms.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { checkVm, isGuest, readVm, runVmRung } from "./vm.ts";

/**
 * The start of the rung `vm` on the Docker of the runner, with two classes. This test holds the parts that need no guest:
 * the bridge, the two ends, the lanes, the count of the kernel and the removal. It is no proof of the rung, because the
 * runner is not a guest. Thus the check of the record must give the problem `no-guest` and no other problem.
 *
 * The run adds one start of the containers and two arms to its job. Its limit keeps the job below its 15 minutes.
 *
 * The job `container` of the workflow `rig.yml` starts this file, and it keeps the records in the folder `vm`.
 */
const route = containerRouteOf(process.env);
const operates = route !== undefined && currentArm(process.env) === undefined && wireRungOf() === "container" && !isGuest(readHost());

/** The peers of C017 operate at the far end. The peers of C047 operate in the test process, so their bytes need the relay and the gateway. */
const CLASSES = ["C017", "C047"];

describe.runIf(operates)("the route of the rung vm on a runner", () => {
  it("brings the bytes of an arm across the bridge, and its record is no proof of the rung", async () => {
    const folder = join(route?.records ?? "", "vm");
    await runVmRung({ classes: CLASSES, workspace: fileURLToPath(new URL("../../../..", import.meta.url)), folder, limitMs: 45_000 });
    const record = readVm(folder, CLASSES);
    for (const one of record.records) expect(one.bytes, one.class).toBeGreaterThan(0);
    expect(checkVm(record).problems.map((one) => `${one.class} ${one.kind}`)).toEqual(["all no-guest"]);
  }, 120_000);
});
