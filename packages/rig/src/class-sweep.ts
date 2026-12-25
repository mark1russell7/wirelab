/**
 * The sweep of each bug class over each package of the catalog. The record `docs/class-sweep.json` gives the state of
 * each pair of a package and a class that applies to it. Thus a reader sees which pairs a probe examined, and which
 * pairs still need a target.
 *
 * A class applies to a package when the package has a format of the class. The formats of a package are the formats of
 * its protocols, and the formats of `PACKAGE_FORMATS` that each package has. A public finding of the class in the
 * package also makes the pair applicable.
 */
import { PACKAGE_FORMATS, type Catalog } from "@wirelab/catalog";
import { findPublicRunProblems } from "./security-gate.ts";
import { reasonOf, SWEEP_REASONS, type ReasonState, type SweepReason } from "./sweep-reasons.ts";

/** The id of the format of the record. */
export const SWEEP_FORMAT = "wirelab-class-sweep/2";

/**
 * The state of an applicable pair. `fails`: a target of the package gives a fail that a pin holds. `passes`: the
 * package has a target, and no pin holds a fail. `open`: the package has no target for the class, and no reason. `held`:
 * the package has no target, and the class is a security class with no public finding in the package. Its run is not
 * public.
 *
 * `excluded` and `waits`: the package has no target, and `sweep-reasons.ts` gives the reason.
 */
export type SweepState = "fails" | "passes" | "open" | ReasonState | "held";

/** The states of a pair, in the order of the record. */
export const SWEEP_STATES: readonly SweepState[] = ["fails", "passes", "open", "excluded", "waits", "held"];

/** One pair that a probe examines: a class, and the package of a target of its probe. */
export interface SweepRun {
  readonly class: string;
  readonly package: string;
  /** True when a pin holds a fail of a target of the package for the class. */
  readonly fails: boolean;
}

/** The classes of one package, by state. `installed` tells if the rig installs the package. */
export interface SweepRow extends Readonly<Record<SweepState, readonly string[]>> {
  readonly package: string;
  readonly installed: boolean;
}

/** The record of the sweep, with the count of the pairs of each state. */
export interface SweepRecord {
  readonly format: typeof SWEEP_FORMAT;
  /** The count of all pairs of a package and a class. */
  readonly pairs: number;
  readonly counts: Readonly<Record<SweepState, number>>;
  readonly packages: readonly SweepRow[];
}

/** The tables of the catalog that the sweep reads. */
export type SweepTables = Pick<
  Catalog,
  "packages" | "packageProtocols" | "protocolFormats" | "classes" | "classFormats" | "findings" | "findingClasses" | "upstream"
>;

/** This function gives the formats of the package `name`: the formats of its protocols, and the formats of each package. */
export function formatsOfPackage(tables: Pick<Catalog, "packageProtocols" | "protocolFormats">, name: string): Set<string> {
  const protocols = new Set(tables.packageProtocols.filter((row) => row.package === name).map((row) => row.protocol));
  return new Set([...PACKAGE_FORMATS, ...tables.protocolFormats.filter((row) => protocols.has(row.protocol)).map((row) => row.format)]);
}

/** This function gives the pairs of a package and a class that a finding of the catalog joins, as `package class`. */
function findingPairs(tables: SweepTables): Set<string> {
  const packages = new Map(tables.findings.map((row) => [row.id, row.package]));
  return new Set(tables.findingClasses.map((row) => `${packages.get(row.finding) ?? ""} ${row.class}`));
}

/**
 * This function gives the record of the sweep. `runs` has each pair that a probe examines, and `installed` has the
 * packages of the rig. `reasons` tells why a pair has no target. A run on a package or a class that the catalog does not
 * have is an error.
 */
export function sweepRecord(tables: SweepTables, runs: readonly SweepRun[], installed: ReadonlySet<string>, reasons: readonly SweepReason[] = SWEEP_REASONS): SweepRecord {
  const packages = new Set(tables.packages.map((row) => row.name));
  const classes = new Set(tables.classes.map((row) => row.id));
  const missing = runs.filter((run) => !packages.has(run.package) || !classes.has(run.class)).map((run) => `${run.class} on ${run.package}`);
  if (missing.length > 0) throw new Error(`The catalog does not have the package or the class of these runs: ${[...new Set(missing)].join(", ")}.`);
  const failed = new Map<string, boolean>();
  for (const run of runs) failed.set(`${run.package} ${run.class}`, run.fails || failed.get(`${run.package} ${run.class}`) === true);
  const found = findingPairs(tables);
  const formatsOfClass = new Map(tables.classes.map((row) => [row.id, tables.classFormats.filter((one) => one.class === row.id).map((one) => one.format)]));
  const rows = tables.packages.map(({ name }): SweepRow => {
    const formats = formatsOfPackage(tables, name);
    const protocols = tables.packageProtocols.filter((row) => row.package === name).map((row) => row.protocol);
    const stateOf = (id: string): SweepState | undefined => {
      const fails = failed.get(`${name} ${id}`);
      if (fails !== undefined) return fails ? "fails" : "passes";
      if (!found.has(`${name} ${id}`) && formatsOfClass.get(id)?.some((format) => formats.has(format)) !== true) return undefined;
      return findPublicRunProblems(tables, id, [name]).length > 0 ? "held" : (reasonOf({ package: name, class: id, protocols, installed: installed.has(name) }, reasons)?.state ?? "open");
    };
    const states = tables.classes.map((row) => [row.id, stateOf(row.id)] as const);
    const inState = (state: SweepState): string[] => states.filter(([, one]) => one === state).map(([id]) => id);
    return { package: name, installed: installed.has(name), fails: inState("fails"), passes: inState("passes"), open: inState("open"), excluded: inState("excluded"), waits: inState("waits"), held: inState("held") };
  });
  const count = (state: SweepState): number => rows.reduce((sum, row) => sum + row[state].length, 0);
  return {
    format: SWEEP_FORMAT,
    pairs: tables.packages.length * tables.classes.length,
    counts: { fails: count("fails"), passes: count("passes"), open: count("open"), excluded: count("excluded"), waits: count("waits"), held: count("held") },
    packages: rows,
  };
}

/** This function gives the text of the record: one line for each package, so a change of one pair changes one line. */
export function sweepText(record: SweepRecord): string {
  const { packages, ...head } = record;
  const lines = packages.map((row) => `    ${JSON.stringify(row)}`);
  return `${JSON.stringify({ ...head, packages: [] }, null, 2).replace(/\[\]\n\}$/, () => `[\n${lines.join(",\n")}\n  ]\n}`)}\n`;
}

/** One pair of the record, with its state. */
export interface SweepPair {
  readonly package: string;
  readonly class: string;
  readonly state: SweepState;
  readonly installed: boolean;
}

/** The filter of the pairs. A field with no value selects each pair. */
export interface SweepFilter {
  readonly package?: string | undefined;
  readonly class?: string | undefined;
  readonly state?: SweepState | undefined;
  readonly installed?: boolean | undefined;
}

/** This function gives the pairs of `record` that `filter` selects, in the order of the packages and the states. */
export function sweepPairs(record: SweepRecord, filter: SweepFilter = {}): SweepPair[] {
  return record.packages
    .filter((row) => (filter.package === undefined || row.package === filter.package) && (filter.installed === undefined || row.installed === filter.installed))
    .flatMap((row) =>
      SWEEP_STATES.filter((state) => filter.state === undefined || state === filter.state).flatMap((state) =>
        row[state].filter((id) => filter.class === undefined || id === filter.class).map((id) => ({ package: row.package, class: id, state, installed: row.installed })),
      ),
    );
}
