/**
 * The share of a client in a large package. The measures of the package `rxjs`, for example, count all its users, but only its
 * module `rxjs/webSocket` is a client. The field `entry` of a package names that module. The code search of GitHub
 * counts the public files that name the module, and the public manifests that name the package. Their quotient is the
 * share of the client, and `priorityOrder` multiplies each measure by it. The script `scripts/measures.ts` makes the counts.
 */
import type { ModuleImports, Package, Source } from "./schema.ts";

/** The two texts for the code search of GitHub that give the counts of one client module. */
export interface ImportQueries {
  readonly package: string;
  readonly module: string;
  /** This text finds the files that name the module. */
  readonly moduleFiles: string;
  /** This text finds the manifests that name the package. */
  readonly packageFiles: string;
}

/** The two tables that a new read of the import counts changes. */
export interface ImportTables {
  readonly sources: readonly Source[];
  readonly moduleImports: readonly ModuleImports[];
}

/** This function gives the searches of each package whose client is a module, not the package root. */
export function importQueries(packages: readonly Package[]): ImportQueries[] {
  return packages.flatMap((one) =>
    one.entry === undefined || one.entry === one.name
      ? []
      : [{ package: one.name, module: one.entry, moduleFiles: `"${one.entry}"`, packageFiles: `"${one.name}" filename:package.json` }],
  );
}

/**
 * This function gives the count of files in the answer of a code search. It throws an error for an answer with a
 * different shape. It also throws for an answer that GitHub cut before the end of the search, because its count is too low.
 */
export function codeSearchCount(body: unknown): number {
  const { total_count: count, incomplete_results: cut } = (body ?? {}) as { readonly total_count?: unknown; readonly incomplete_results?: unknown };
  if (!Number.isInteger(count) || (count as number) < 0) throw new Error("The answer of the code search has no count.");
  if (cut !== false) throw new Error("GitHub ended the code search before it was complete.");
  return count as number;
}

/**
 * This function gives the share of the users of a package that import its client module, from 0 to 1. A project has one
 * manifest, but it can import the module in more than one file. Thus the share is an upper estimate, and 1 is its limit.
 */
export function clientShare(row: Pick<ModuleImports, "moduleFiles" | "packageFiles">): number {
  return Math.min(1, row.moduleFiles / row.packageFiles);
}

/** This function adds the source and the rows of a new read. It throws an error when the tables already have the source id. */
export function addImports(tables: ImportTables, source: Source, rows: readonly ModuleImports[]): ImportTables {
  if (tables.sources.some((one) => one.id === source.id)) throw new Error(`The table sources already has the source ${source.id}.`);
  const stray = rows.find((row) => row.source !== source.id);
  if (stray !== undefined) throw new Error(`The row of ${stray.package} is not a row of the read ${source.id}.`);
  return { sources: [...tables.sources, source], moduleImports: [...tables.moduleImports, ...rows] };
}
