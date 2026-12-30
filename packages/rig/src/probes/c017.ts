/**
 * The probe of the class C017: a stream cut inside a length prefix or a header ends with no error. The probe cuts the
 * valid stream of each target at each point of the matrix of C017, and the oracle `errorOnCut` judges each outcome.
 */
import { matrixRows, random } from "@mark1russell7/rigor-generators";
import { catalog } from "@wirelab/catalog";
import { limitCell } from "../cell-limit.ts";
import { CUTS, PLACES, cutCasesAt, type Cut, type Place } from "../cuts.ts";
import { dimensionsOf } from "../matrix.ts";
import { errorOnCut, outcomeText, type Verdict } from "../outcome.ts";
import type { EnvelopeTarget } from "../targets/target.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C017";

/** One result of the probe: one cut stream on one target. */
export interface ProbeResult {
  readonly target: string;
  readonly package: string;
  readonly version: string;
  readonly frame: Place;
  readonly cut: Cut;
  /** The width of the prefix of the cut frame. */
  readonly prefixWidth: number;
  /** The bytes of the cut frame that the cut stream keeps. */
  readonly keep: number;
  readonly verdict: Verdict;
  readonly outcome: string;
}

/**
 * The known fails of `@connectrpc/connect-web` 2.3.0: the candidate c10 of the W16 review, connect-es#1901. A bare
 * prefix after the end marker ends with no error. The probe at each rung finds these fails again.
 */
export const CONNECT_WEB_KNOWN_FAILS: readonly string[] = [
  "connect-web/connect-stream | after the end marker | after the full prefix with 0 payload bytes",
  "connect-web/grpc-web-unary | after the end marker | after the full prefix with 0 payload bytes",
];

/** The cuts inside a frame of 5 bytes of prefix, with no cut at a field boundary: the boundary is a cut at 1 byte. */
const GRPC_CUTS = ["1 byte into the prefix", "prefix width - 1", "after the full prefix with 0 payload bytes", "inside the payload"] as const;

/**
 * The known fails of `@grpc/grpc-js` 1.14.7 (F0249). A response cut inside a message ends with success when its trailers
 * have `grpc-status` 0. Each cut of the stream fails. The unary call fails only for a cut after its one message.
 */
export const GRPC_JS_KNOWN_FAILS: readonly string[] = [
  ...(["first", "middle", "after the end marker"] as const).flatMap((place) => GRPC_CUTS.map((cut) => `grpc-js/stream | ${place} | ${cut}`)),
  ...GRPC_CUTS.map((cut) => `grpc-js/unary | after the end marker | ${cut}`),
];

/** This function gives each fail as one line: the target, the place and the cut. */
export function failLines(results: readonly ProbeResult[]): string[] {
  return results.filter((one) => one.verdict === "fail").map((one) => `${one.target} | ${one.frame} | ${one.cut}`);
}

/**
 * This function compares the adapter with the catalog. It gives each value of the dimensions `frame` and `cut` of C017
 * that the adapter does not know. It also gives each value of the adapter that the catalog does not have.
 */
export function adapterProblems(): string[] {
  const dimensions = dimensionsOf(catalog.classDimensions, CLASS_ID, ["frame", "cut"]);
  const problems: string[] = [];
  const compare = (name: string, known: readonly string[]): void => {
    const listed = dimensionsOf(catalog.classDimensions, CLASS_ID)[name] ?? [];
    for (const value of listed) if (!known.includes(value)) problems.push(`${name}: the adapter has no value "${value}".`);
    for (const value of known) if (!listed.includes(value)) problems.push(`${name}: the catalog has no value "${value}".`);
  };
  compare("frame", PLACES);
  compare("cut", CUTS);
  if (Object.keys(dimensions).length !== 2) problems.push("C017 needs the dimensions frame and cut.");
  return problems;
}

/** This function starts the probe on each target, one cut stream at a time, and gives each result. */
export async function runProbe(targets: readonly EnvelopeTarget[]): Promise<ProbeResult[]> {
  // The matrix of C017 is small, so `matrixRows` gives each combination.
  const rows = matrixRows(dimensionsOf(catalog.classDimensions, CLASS_ID, ["frame", "cut"]), random(CLASS_ID));
  const results: ProbeResult[] = [];
  for (const target of targets) {
    const stream = target.stream();
    for (const row of rows) {
      const frame = row["frame"] as Place;
      const cut = row["cut"] as Cut;
      for (const one of cutCasesAt(stream, frame, cut)) {
        const outcome = await limitCell({ class: CLASS_ID, line: `${target.id} | ${frame} | ${cut} | ${String(one.keep)} bytes` }, () => target.run(one.bytes));
        const cutFrame = frame === "after the end marker" ? stream.frames[0] : stream.frames[one.frame];
        results.push({
          target: target.id,
          package: target.package,
          version: target.version,
          frame,
          cut,
          prefixWidth: cutFrame?.prefix ?? 0,
          keep: one.keep,
          verdict: errorOnCut(outcome),
          outcome: outcomeText(outcome),
        });
      }
    }
  }
  return results;
}
