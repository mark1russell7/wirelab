/**
 * The gaps of the probe map in the order of their worth, and the reasons of the pairs that cannot exist.
 *
 * A gap is a pair of a bug class and a rung where the class has a layer and no probe operates. `orderedGaps` sorts the
 * gaps. The class with the most real bugs in the catalog comes first. For one class, the rung with the lowest price of one
 * run comes first. `rung-prices.json` has the prices, each with its run.
 *
 * A pair that is not in the coverage cannot exist, because the rung has no layer that the class needs. The list `absent` of
 * the map gives the reason of each such pair. `absenceProblems` refuses a pair with no reason, and an empty reason.
 */
import { rigCoverage, type RigMap } from "@mark1russell7/rigor-testkit/rigs";
import prices from "./rung-prices.json" with { type: "json" };

/** The basis of a price: a run of this rig, a run of a neighbor repository, or no run. */
export const PRICE_BASES = ["measured", "neighbor", "none"] as const;

/** The price of one run of a rung with each of its classes. */
export interface RungPrice {
  readonly rung: string;
  /** The time of the job in seconds, or null when no run exists. */
  readonly seconds: number | null;
  readonly basis: (typeof PRICE_BASES)[number];
  /** The URL of the run. */
  readonly source?: string | undefined;
  readonly text: string;
}

/** The price of one run of each rung. */
export const RUNG_PRICES: readonly RungPrice[] = prices as readonly RungPrice[];

/** One entry of the list `absent` of the map: the reason why the classes with a need have no pair at some rungs. */
export interface AbsentEntry {
  /** The trait that the classes need. */
  readonly needs: string;
  /** The rungs that do not give the trait. */
  readonly env: readonly string[];
  readonly reason: string;
}

/** The probe map with the reasons of the pairs that cannot exist. The format `rigor-rigs/1` ignores the list. */
export interface ProbeMap extends RigMap {
  readonly absent?: readonly AbsentEntry[];
}

/** One gap of the map, with its place in the order. */
export interface OrderedGap {
  readonly class: string;
  readonly rung: string;
  /** The count of the findings of the class in the catalog. */
  readonly bugs: number;
  /** The price of one run of the rung in seconds, or null when no run exists. */
  readonly seconds: number | null;
}

/** One pair that cannot exist, with its reason. */
export interface AbsentPair {
  readonly class: string;
  readonly rung: string;
  readonly reason: string;
}

/** The values of a pair of the map. */
interface Pair {
  readonly class: string;
  readonly rung: string;
}

/** This function gives the price of a gap for the order. A rung with no run is the last one. */
const priceOf = (gap: OrderedGap): number => gap.seconds ?? Number.MAX_SAFE_INTEGER;

const textOf = (pair: Pair): string => `${pair.class}@${pair.rung}`;

/** This function gives each pair of the map that has a state: gated, planned or gap. */
function coveredPairs(map: ProbeMap): (Pair & { readonly state: string })[] {
  return rigCoverage(map).cells.map((cell) => ({ class: cell.values["class"] ?? "", rung: cell.values["env"] ?? "", state: cell.state }));
}

/** This function gives the count of the findings of each class. A finding with two classes counts one time in each. */
export function bugsByClass(rows: readonly { readonly finding: string; readonly class: string }[]): Map<string, number> {
  const findings = new Map<string, Set<string>>();
  for (const row of rows) findings.set(row.class, (findings.get(row.class) ?? new Set()).add(row.finding));
  return new Map([...findings].map(([id, own]) => [id, own.size]));
}

/**
 * This function gives the gaps of `map` in their order: the most bugs first, then the lowest price of one run. A rung
 * with no price comes after each rung with a price. Two classes with the same count keep the order of their ids.
 */
export function orderedGaps(map: ProbeMap, bugs: ReadonlyMap<string, number>, rungPrices: readonly RungPrice[] = RUNG_PRICES): OrderedGap[] {
  const secondsOf = new Map(rungPrices.map((one) => [one.rung, one.seconds]));
  const rungs = map.dimensions["env"] ?? [];
  return coveredPairs(map)
    .filter((one) => one.state === "gap")
    .map((one) => ({ class: one.class, rung: one.rung, bugs: bugs.get(one.class) ?? 0, seconds: secondsOf.get(one.rung) ?? null }))
    .sort(
      (one, other) =>
        other.bugs - one.bugs || one.class.localeCompare(other.class) || priceOf(one) - priceOf(other) || rungs.indexOf(one.rung) - rungs.indexOf(other.rung),
    );
}

/** This function gives the entries of the list `absent` that apply to a pair. */
function entriesOf(map: ProbeMap, pair: Pair): AbsentEntry[] {
  const needs = map.traits?.["class"]?.[pair.class]?.needs ?? [];
  return (map.absent ?? []).filter((one) => needs.includes(one.needs) && one.env.includes(pair.rung));
}

/** This function gives each pair of a class and a rung of the map that has no state. */
function missingPairs(map: ProbeMap): Pair[] {
  const covered = new Set(coveredPairs(map).map(textOf));
  return (map.dimensions["class"] ?? []).flatMap((id) => (map.dimensions["env"] ?? []).map((rung) => ({ class: id, rung }))).filter((pair) => !covered.has(textOf(pair)));
}

/** This function gives each pair that cannot exist, with the reason of the map. A pair with no reason has an empty text. */
export function absentPairs(map: ProbeMap): AbsentPair[] {
  return missingPairs(map).map((pair) => ({ ...pair, reason: entriesOf(map, pair)[0]?.reason.trim() ?? "" }));
}

/** The kinds of a problem of the reasons. */
export const ABSENCE_PROBLEM_KINDS = ["empty-reason", "no-reason", "two-reasons", "pair-exists", "no-pair"] as const;

/** One problem of the reasons of the map. */
export interface AbsenceProblem {
  readonly kind: (typeof ABSENCE_PROBLEM_KINDS)[number];
  readonly text: string;
}

/**
 * This function gives the problems of the reasons of `map`. Each pair with no state needs one reason with a text. An
 * entry of the list gives no reason for a pair that exists. At each of its rungs, it applies to one pair or more.
 */
export function absenceProblems(map: ProbeMap): AbsenceProblem[] {
  const problems: AbsenceProblem[] = [];
  const add = (kind: AbsenceProblem["kind"], text: string): number => problems.push({ kind, text });
  for (const entry of map.absent ?? []) {
    if (entry.reason.trim() === "") add("empty-reason", `The reason for the need ${entry.needs} is empty.`);
  }
  for (const pair of missingPairs(map)) {
    const { length } = entriesOf(map, pair);
    if (length === 0) add("no-reason", `${textOf(pair)} has no state and no reason.`);
    if (length > 1) add("two-reasons", `${textOf(pair)} has ${String(length)} reasons.`);
  }
  for (const pair of coveredPairs(map)) {
    if (entriesOf(map, pair).length > 0) add("pair-exists", `${textOf(pair)} has the state ${pair.state} and also a reason why it cannot exist.`);
  }
  const absent = missingPairs(map);
  for (const entry of map.absent ?? []) {
    for (const rung of entry.env) {
      if (!absent.some((pair) => pair.rung === rung && entriesOf(map, pair).includes(entry))) add("no-pair", `The reason for the need ${entry.needs} applies to no pair at ${rung}.`);
    }
  }
  return problems;
}
