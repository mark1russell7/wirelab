import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { containerRouteOf, startScriptPeer, wireRungOf } from "../peer-route.ts";
import { armProblems, checkArms, wireClasses, readArms, runArms, type ArmRecord } from "./arms.ts";
import { openRigFabric, type RigFabric } from "./fabric.ts";
import { devicesOf } from "./lanes.ts";

/**
 * The rung `fabric`. This file starts the fabric one time, and then it starts the container arm of each class on a route
 * across the fabric (`arms.ts`). Each class then has one case here, on the record of its arm.
 *
 * The name of this file ends in `.container.test.ts`, so the job `container` of the workflow `rig.yml` starts it. The
 * records go to the folder `fabric` of the records of that job, and the job keeps them.
 *
 * A run with an arm of `rig-arms.yml` skips this file, because such a run installs a different version of one package.
 */
const route = containerRouteOf(process.env);
const operates = route !== undefined && currentArm(process.env) === undefined && wireRungOf() === "container";

/** The limit of all arms, in ms. This rung adds at most three minutes to the job, so a longer run is of no use. */
const ARMS_LIMIT_MS = 180_000;

/** The limit of the start and of all arms, in ms. With the other container arms, the job stays below its 15 minutes. */
const RUN_LIMIT_MS = ARMS_LIMIT_MS + 180_000;

describe.runIf(operates)("the rung fabric", () => {
  const classes = wireClasses();
  const folder = join(route?.records ?? "", "fabric");
  let fabric: RigFabric | undefined;
  let records: ArmRecord[] = [];
  let exit: number | undefined;
  /** The bytes that leaf1 sent to the near end during the arms. */
  let toNear = 0;

  beforeAll(async () => {
    mkdirSync(folder, { recursive: true });
    fabric = await openRigFabric(fileURLToPath(new URL("../../../..", import.meta.url)), folder);
    const before = await fabric.bytesToNear();
    exit = await runArms({ rung: "fabric", classes, lanes: fabric.lanes, folder, limitMs: ARMS_LIMIT_MS });
    toNear = (await fabric.bytesToNear()) - before;
    records = readArms(folder, classes);
    writeFileSync(join(folder, "arms.json"), `${JSON.stringify({ format: "wirelab-fabric-arms/1", bytesToNear: toNear, records }, null, 2)}\n`);
  }, RUN_LIMIT_MS);

  afterAll(async () => {
    await fabric?.close();
  }, 60_000);

  it.each(classes)("%s finds its planted bug and is quiet on correct code, across the fabric", (id) => {
    const record = records.find((one) => one.class === id);
    expect(record === undefined ? undefined : armProblems(record)).toEqual([]);
  });

  it("has a record for each class, with no problem, and the run of the arms ended well", () => {
    expect(records.map((one) => one.class)).toEqual(classes);
    expect(checkArms(records).problems).toEqual([]);
    expect(exit).toBe(0);
  });

  it("brought each byte of the arms through leaf1, by the counter of its interface", () => {
    // The records of the proxy and the counter of the kernel of leaf1 are two different witnesses.
    const bytes = records.reduce((sum, one) => sum + one.bytes, 0);
    expect(bytes).toBeGreaterThan(0);
    expect(toNear).toBeGreaterThan(bytes);
  });

  it("keeps an open response when the spine that carries it goes silent, and the route moves to the other spine", async () => {
    // This fault exists only at this rung. The links stay up, so only BFD between the routers can find it.
    if (fabric === undefined) throw new Error("The fabric is not open.");
    const parts = Array.from({ length: 40 }, (_, at) => `part ${String(at)}\n`);
    const peer = await startScriptPeer({ routes: [{ path: "/long", replies: [{ body: parts, framing: "chunked", gapMs: 100 }] }] }, { ...fabric.lanes[0] });
    try {
      // One path on each leaf, so the response goes across this spine and no other.
      for (const own of Object.values(await fabric.routes())) expect(devicesOf(own)).toEqual(["eth1"]);
      const response = await fetch(`${peer.url}/long`);
      const reader = (response.body ?? new ReadableStream<Uint8Array>()).getReader();
      const decoder = new TextDecoder();
      let text = decoder.decode((await reader.read()).value, { stream: true });
      await fabric.silenceSpine();
      expect(text.length).toBeLessThan(parts.join("").length);
      for (let next = await reader.read(); !next.done; next = await reader.read()) text += decoder.decode(next.value, { stream: true });
      expect(text).toBe(parts.join(""));
      for (const own of Object.values(await fabric.routes())) expect(devicesOf(own)).toEqual(["eth2"]);
    } finally {
      await peer.close();
    }
  }, 60_000);
});
