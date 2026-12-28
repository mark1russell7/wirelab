import { matrixRows, random } from "@mark1russell7/rigor-generators";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { CUTS, PLACES } from "../cuts.ts";
import { dimensionsOf } from "../matrix.ts";
import { apacheArrowTarget } from "../targets/apache-arrow.ts";
import { awsSdkS3Target } from "../targets/aws-sdk-s3.ts";
import { codecCutTargets } from "../targets/codec-sweeps.ts";
import { connectWebTargets } from "../targets/connect-web.ts";
import { cutFrameTargets } from "../targets/frame-sweeps.ts";
import { grpcJsTargets } from "../targets/grpc-js.ts";
import { cutReplyTargets } from "../targets/source-sweeps.ts";
import { CLASS_ID, CONNECT_WEB_KNOWN_FAILS, GRPC_JS_KNOWN_FAILS, adapterProblems, failLines, runProbe } from "./c017.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";

/**
 * The runs of the probes start only when the environment variable `RIG` is `1`, in the workflow `rig.yml`. Each run
 * starts servers and clients, so it is not part of the local checks.
 */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its target. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each target of C017. */
const targets = [...connectWebTargets, apacheArrowTarget, awsSdkS3Target, ...grpcJsTargets];

describe("C017: the adapter and the catalog", () => {
  it("has each value of the dimensions frame and cut of the catalog, and no other value", () => {
    expect(adapterProblems()).toEqual([]);
  });

  it("examines each combination of frame and cut, because the matrix is small", () => {
    const dimensions = dimensionsOf(catalog.classDimensions, CLASS_ID, ["frame", "cut"]);
    const rows = matrixRows(dimensions, random(CLASS_ID));
    const keys = new Set(rows.map((row) => `${row["frame"]} | ${row["cut"]}`));
    expect(keys.size).toBe(PLACES.length * CUTS.length);
    expect(rows).toHaveLength(keys.size);
  });
});

describe.runIf(rigEnabled)("C017 on @connectrpc/connect-web", () => {
  it("finds the known instance again: a bare prefix after the end marker ends with no error", async () => {
    const results = await runProbe(connectWebTargets);
    writeReport(results, "connect-web");
    // The known instance: the candidate c10 of the W16 review of connect-web 2.3.0.
    expect(failLines(results)).toEqual(expect.arrayContaining([...CONNECT_WEB_KNOWN_FAILS]));
    // Each cut inside the stream gives an error. Only the cuts after the end marker are known to fail.
    expect(results.filter((one) => one.verdict === "fail" && one.frame !== "after the end marker")).toEqual([]);
  }, 120_000);
});

describe.runIf(rigEnabled)("C017 on @grpc/grpc-js", () => {
  it("finds the known instance again: a response cut inside a message ends with success when its trailers say OK", async () => {
    const results = await runProbe(grpcJsTargets);
    writeReport(results, "grpc-js");
    // The known instance: F0249. The other cuts of the unary call give the error UNIMPLEMENTED.
    expect(failLines(results).sort()).toEqual([...GRPC_JS_KNOWN_FAILS].sort());
  }, 120_000);
});

describe.runIf(rigEnabled)("C017 on apache-arrow", () => {
  it("finds the known instance again: a stream cut inside the 8-byte prefix of a message reads with no error", async () => {
    const results = await runProbe([apacheArrowTarget]);
    writeReport(results, "apache-arrow");
    // The known instance: F0145, apache/arrow-js#535.
    expect(failLines(results)).toEqual(
      expect.arrayContaining([
        "apache-arrow/table-from-ipc | middle | 1 byte into the prefix",
        "apache-arrow/table-from-ipc | middle | prefix width - 1",
      ]),
    );
    // W26-R3: a stream that ends after the 4-byte continuation marker of a message also reads with no error.
    expect(failLines(results)).toEqual(
      expect.arrayContaining(
        (["first", "middle", "after the end marker"] as const).map((place) => `apache-arrow/table-from-ipc | ${place} | at a field boundary of the prefix`),
      ),
    );
  }, 60_000);
});

describe.runIf(rigEnabled)("C017 on @aws-sdk/client-s3", () => {
  it("finds the known instance again: an event stream cut inside the 4-byte total length ends with no error", async () => {
    const results = await runProbe([awsSdkS3Target]);
    writeReport(results, "aws-sdk-s3");
    // The known instance: F0140, smithy-lang/smithy-typescript#2367.
    expect(failLines(results)).toEqual(
      expect.arrayContaining([
        "aws-sdk/s3-select-object-content | middle | 1 byte into the prefix",
        "aws-sdk/s3-select-object-content | middle | prefix width - 1",
      ]),
    );
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C017 on an arm", () => {
  it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = arm.arm.targets.map((id) => {
      const target = targets.find((one) => one.id === id);
      if (target === undefined) throw new Error(`The rig has no target "${id}".`);
      return target;
    });
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    if (arm.kind === "base") expect(failLines(results)).not.toEqual([]);
    else expect(failLines(results)).toEqual([]);
  }, 120_000);
});

describeSweep(CLASS_ID, "codec-cut", codecCutTargets);
describeSweep(CLASS_ID, "cut-frame", cutFrameTargets);
describeSweep(CLASS_ID, "cut-reply", cutReplyTargets);
