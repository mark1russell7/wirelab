import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { announcedLimitTargets } from "../targets/announced-limits.ts";
import { reconnectStateTargets } from "../targets/reconnect-state.ts";
import { replyMatchingTargets } from "../targets/reply-matching.ts";
import { reservedFieldTargets } from "../targets/reserved-fields.ts";
import { settleTargets } from "../targets/settle-targets.ts";
import { transportPathTargets } from "../targets/transport-paths.ts";
import { wireTargets } from "../targets/wire-targets.ts";
import { KNOWN_SETTLE_FAILS, settleLine } from "./c007.ts";
import { KNOWN as KNOWN_C012 } from "./c012.ts";
import { KNOWN as KNOWN_C029 } from "./c029.ts";
import { KNOWN as KNOWN_C030 } from "./c030.ts";
import { KNOWN as KNOWN_C031 } from "./c031.ts";
import { KNOWN_WIRE_FAILS, wireCases } from "./c032.ts";
import { KNOWN as KNOWN_C047 } from "./c047.ts";
import { FIXED_FAILS, isFixedFail } from "./fixed-fails.ts";
import { replyLine } from "./replies.ts";
import { valueLines } from "./values.ts";

/** The value targets of the probes with a case in `FIXED_FAILS`, by the class of the probe. */
const valueTargets = {
  C012: reconnectStateTargets,
  C029: reservedFieldTargets,
  C030: announcedLimitTargets,
  C031: replyMatchingTargets,
  C047: transportPathTargets,
} as const;

/** One bad case of a probe: its line, the class of the probe, and the version of the target. */
interface BadCase {
  readonly line: string;
  readonly class: string;
  readonly version: string;
}

/** Each bad case of the probes with a case in `FIXED_FAILS`. */
const badCases: readonly BadCase[] = [
  ...Object.entries(valueTargets).flatMap(([id, targets]) =>
    targets.flatMap((target) => valueLines([target], (one) => one.control !== true).map((line) => ({ line, class: id, version: target.version }))),
  ),
  ...settleTargets.flatMap((target) =>
    target.cases.filter((one) => one.control !== true).map((one) => ({ line: settleLine({ target: target.id, detail: one.detail }), class: "C007", version: target.version })),
  ),
  ...wireCases(wireTargets)
    .filter((one) => one.control !== true)
    .map((one) => ({ line: replyLine(one), class: "C032", version: wireTargets.find((target) => target.id === one.target)?.version ?? "" })),
];

/** The lines of the known fails of the same probes. */
const knownLines = new Set([KNOWN_SETTLE_FAILS, KNOWN_C012, KNOWN_C029, KNOWN_C030, KNOWN_C031, KNOWN_C047].flatMap((one) => Object.keys(one)));

describe("the bad cases with a fix in the release of the rig", () => {
  it.each(Object.entries(FIXED_FAILS))("%s is a bad case of the class of its finding, on the release with the fix", (line, fixed) => {
    const found = badCases.filter((one) => one.line === line);
    expect(found.map((one) => one.version)).toEqual([fixed.release]);
    expect(catalog.findingClasses).toContainEqual(expect.objectContaining({ finding: fixed.finding, class: found[0]?.class }));
  });

  it("are not known fails", () => {
    expect(Object.keys(FIXED_FAILS).filter((line) => knownLines.has(line) || KNOWN_WIRE_FAILS[line.split(" | ")[0] ?? ""] !== undefined)).toEqual([]);
  });

  it("have an own line only, not a property of each object", () => {
    expect(isFixedFail("toString")).toBe(false);
    expect(isFixedFail("mqtt/connack-limits | receive maximum | limit + 1 | 3 QoS 1 publishes at once, Receive Maximum 2")).toBe(false);
  });
});
