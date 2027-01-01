/**
 * The reach of a change: the arms whose result the change can alter. The workflow `rig-arms.yml` starts only these arms.
 * The plan job of the workflow has no install, so this file imports only `node:` modules.
 *
 * An arm job examines the arm block of a test file. Each arm block takes only the targets of its arm. So the result of an
 * arm depends on the closure of its roots. The roots are the probe module of its class and the files that define its
 * targets. The test files that import that probe module are also roots.
 *
 * A test file or a target list (`*-targets.ts`) only picks targets by id. So the
 * closure does not go from them into the files of other targets, or into the probe modules of other classes. The suite of
 * the main CI imports each file, so it finds a fault that occurs when a module loads.
 *
 * The closure leaves out the files of other targets only when each target of the arm has a home (`targetHomes`). The test
 * of this file shows that each module that gives an arm target is its home or imports its home.
 *
 * A file with only types emits no JavaScript, and an arm job does not examine the types. So a change to such a file
 * reaches no arm, when the file has only types before and after the change (`typesOnly`).
 */
import { posix } from "node:path";
import type { Arm } from "./arms.ts";

/** The folder of the rig in the repository. */
export const RIG = "packages/rig";

/** The file of the arms. A change to it reaches only the arms whose entries change. */
export const ARMS_FILE: string = `${RIG}/src/arms.json`;

/** The folder of the targets in the repository. */
const TARGETS = `${RIG}/src/targets/`;

/** A probe module of a class, for example `src/probes/c001.ts`. */
const PROBE_MODULE = /^packages\/rig\/src\/probes\/c\d{3}\.ts$/;

/** This function gives the relative imports of the source `text` of `path`, as paths of the repository. */
export function importsOf(path: string, text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\b(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)) {
    const spec = match[1];
    if (spec !== undefined) found.push(posix.normalize(posix.join(posix.dirname(path), spec)));
  }
  return found;
}

/**
 * This function gives the homes of the targets of `arms`. The homes of a target id are the files of `src/targets` that
 * have the id as a quoted string. A module specifier is not an id: a target id can be the name of the module that the
 * target examines, as `partysocket/ws`. A target whose id the code computes has no home.
 */
export function targetHomes(texts: ReadonlyMap<string, string>, arms: readonly Arm[]): Map<string, string[]> {
  const homes = new Map<string, string[]>();
  const ids = [...texts]
    .filter(([path]) => path.startsWith(TARGETS))
    .map(([path, text]) => [path, text.replace(SPECIFIER, "")] as const);
  for (const id of new Set(arms.flatMap((arm) => arm.targets))) {
    homes.set(
      id,
      ids.filter(([, text]) => text.includes(`"${id}"`)).map(([path]) => path),
    );
  }
  return homes;
}

/** A module specifier in a source text: after `from`, after a bare `import`, or in a call of `import()`. */
const SPECIFIER = /\bfrom\s*"[^"\n]*"|\bimport\s*"[^"\n]*"|\bimport\s*\(\s*"[^"\n]*"\s*\)/g;

/** A token of a source text: its text, the depth of brackets before it, and if a line break comes before it. */
interface Token {
  readonly text: string;
  readonly depth: number;
  readonly newline: boolean;
}

/**
 * This function gives the tokens of `text` without the comments. It gives undefined for a template literal, a line break
 * in a string, a comment that does not end and brackets that do not match. The check of types then fails.
 */
function tokensOf(text: string): Token[] | undefined {
  const tokens: Token[] = [];
  let depth = 0;
  let newline = false;
  for (let at = 0; at < text.length; ) {
    const char = text.charAt(at);
    if (char === "\n") {
      newline = true;
      at += 1;
    } else if (/\s/.test(char)) {
      at += 1;
    } else if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      at = end === -1 ? text.length : end;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      if (end === -1) return undefined;
      if (text.slice(at, end).includes("\n")) newline = true;
      at = end + 2;
    } else {
      if (char === "`") return undefined;
      let end = at + 1;
      if (char === '"' || char === "'") {
        while (end < text.length && text.charAt(end) !== char) {
          if (text.charAt(end) === "\n") return undefined;
          end += text.charAt(end) === "\\" ? 2 : 1;
        }
        if (end >= text.length) return undefined;
        end += 1;
      } else if (/[\w$]/.test(char)) {
        while (end < text.length && /[\w$]/.test(text.charAt(end))) end += 1;
      } else if (text.startsWith("=>", at)) {
        end = at + 2;
      }
      tokens.push({ text: text.slice(at, end), depth, newline });
      newline = false;
      if ("([{".includes(char)) depth += 1;
      if (")]}".includes(char)) depth -= 1;
      if (depth < 0) return undefined;
      at = end;
    }
  }
  return depth === 0 ? tokens : undefined;
}

/** This function tells if `text` is a name, for example `Outcome`. */
const isName = (text: string | undefined): boolean => text !== undefined && /^[A-Za-z_$][\w$]*$/.test(text);

/**
 * This function gives the number of tokens of the head of a type statement at `at`, or 0 when no type statement starts
 * there. The heads are `import type`, `export type`, `type`, `interface` and `export interface`. The function also
 * examines the tokens after the head, because `type = 1` and `import type from "./a.ts"` are code.
 */
function headAt(tokens: readonly Token[], at: number): number {
  const text = (offset: number): string | undefined => tokens[at + offset]?.text;
  const exported = text(0) === "export" ? 1 : 0;
  if (text(exported) === "interface" && isName(text(exported + 1))) return exported + 1;
  if (`${text(0)} ${text(1)}` === "import type") {
    return text(2) === "{" || text(2) === "*" || (isName(text(2)) && text(2) !== "from") ? 2 : 0;
  }
  if (exported === 1 && text(1) === "type") return text(2) === "{" || text(2) === "*" || isName(text(2)) ? 2 : 0;
  if (text(0) === "type" && isName(text(1)) && (text(2) === "=" || text(2) === "<")) return 1;
  return 0;
}

/** A token before a line break that continues a type, for example the `|` of a union. */
const CONTINUES_BEFORE = new Set(["=", "|", "&", "?", ":", "=>", ",", "extends"]);

/** A token after a line break that continues a type, for example the `|` of a union. */
const CONTINUES_AFTER = new Set(["|", "&", "?", ":", "=>", "extends"]);

/**
 * This function tells if the source `text` has only type statements, so it emits no JavaScript. A doubtful text gives
 * false. The reach of a change to the file is then the reach of a change to code.
 */
export function typesOnly(text: string): boolean {
  const tokens = tokensOf(text);
  if (tokens === undefined || tokens.length === 0) return false;
  let at = 0;
  while (at < tokens.length) {
    const head = headAt(tokens, at);
    if (head === 0) return false;
    const isInterface = tokens[at + head - 1]?.text === "interface";
    at += head;
    for (; at < tokens.length; at += 1) {
      const token = tokens[at];
      if (token === undefined || token.depth > 1) continue;
      // A semicolon or the closing brace of an interface ends the statement.
      if ((token.depth === 0 && token.text === ";") || (isInterface && token.depth === 1 && token.text === "}")) {
        at += 1;
        while (tokens[at]?.text === ";") at += 1;
        break;
      }
      if (token.depth === 1 || !token.newline) continue;
      // After a line break at the depth 0, the type continues, or a new type statement starts.
      if (CONTINUES_AFTER.has(token.text) || CONTINUES_BEFORE.has(tokens[at - 1]?.text ?? "")) continue;
      if (!isInterface && headAt(tokens, at) > 0) break;
      return false;
    }
  }
  return true;
}

/** The import graph of the sources of the rig, and the homes of the arm targets. */
interface Graph {
  readonly imports: ReadonlyMap<string, readonly string[]>;
  readonly homes: ReadonlyMap<string, readonly string[]>;
  /** The arm targets that each file is a home of. */
  readonly housed: ReadonlyMap<string, readonly string[]>;
}

/** This function gives the graph of `texts`: each source file of the rig, with its path in the repository. */
function graphOf(texts: ReadonlyMap<string, string>, arms: readonly Arm[]): Graph {
  const imports = new Map([...texts].map(([path, text]) => [path, importsOf(path, text)] as const));
  const homes = targetHomes(texts, arms);
  const housed = new Map<string, string[]>();
  for (const [id, paths] of homes) for (const path of paths) housed.set(path, [...(housed.get(path) ?? []), id]);
  return { imports, homes, housed };
}

/** This function tells if `path` only picks targets by id: a test file or a target list. */
const picksTargets = (path: string): boolean => path.endsWith(".test.ts") || path.endsWith("-targets.ts");

/** This function tells if `path` starts tests: a test file, or a setup file that defines tests for the test files that import it. */
const startsTests = (path: string): boolean => /\.test(-setup)?\.ts$/.test(path);

/** This function gives the probe module of the class of `arm`. */
const probeOf = (arm: Arm): string => `${RIG}/src/probes/${arm.class.toLowerCase()}.ts`;

/** This function tells if each target of `arm` has a home. Only then can its closure leave out the files of other targets. */
export function cutsTargets(arm: Arm, homes: ReadonlyMap<string, readonly string[]>): boolean {
  return arm.targets.every((id) => (homes.get(id) ?? []).length > 0);
}

/** This function gives each source file whose change can alter the result of `arm`. */
function closureOf(arm: Arm, graph: Graph): Set<string> {
  const probe = probeOf(arm);
  const cuts = cutsTargets(arm, graph.homes);
  const own = (path: string): boolean => (graph.housed.get(path) ?? []).some((id) => arm.targets.includes(id));
  const other = (path: string): boolean => cuts && (graph.housed.get(path) ?? []).length > 0 && !own(path);
  const roots = [...graph.imports.keys()].filter(
    (path) => path === probe || own(path) || (path.endsWith(".test.ts") && (graph.imports.get(path) ?? []).includes(probe)),
  );
  const seen = new Set<string>();
  const next = [...roots];
  for (let path = next.pop(); path !== undefined; path = next.pop()) {
    if (seen.has(path) || !graph.imports.has(path)) continue;
    seen.add(path);
    for (const one of graph.imports.get(path) ?? []) {
      if (picksTargets(path) && (other(one) || (PROBE_MODULE.test(one) && one !== probe))) continue;
      next.push(one);
    }
  }
  return seen;
}

/** The folder of the data of the catalog. The rig reads it through the object `catalog` of `@wirelab/catalog`. */
export const CATALOG_DATA = "packages/catalog/src/data/";

/** The data file that links each finding of the catalog to its classes. */
export const FINDING_CLASSES: string = `${CATALOG_DATA}finding-classes.json`;

/**
 * This function gives the tables of the catalog that the source files `paths` read: each name after `catalog.`. It gives
 * undefined when a file can read any table. One cause is an import of a value of `@wirelab/catalog` other than
 * `catalog`. A different use of `catalog` or of the type `Catalog` is the other cause. A destructure, a call with `catalog` and a parameter of the
 * type `Catalog` can read a table with no text `catalog.` in the file. The tables come from the code, so a new read
 * of an arm changes them. A caller that examines many closures gives `tablesOf`, so that it scans each file one time.
 */
export function catalogTables(
  texts: ReadonlyMap<string, string>,
  paths: Iterable<string>,
  tablesOf: (path: string) => ReadonlySet<string> | undefined = (path) => fileTables(path, texts.get(path) ?? ""),
): Set<string> | undefined {
  const tables = new Set<string>();
  for (const path of paths) {
    const own = tablesOf(path);
    if (own === undefined) return undefined;
    for (const table of own) tables.add(table);
  }
  return tables;
}

/** This function gives the tables that the source file `path` with the text `text` reads, or undefined when it can read any table. */
function fileTables(path: string, text: string): Set<string> | undefined {
  const tables = new Set<string>();
  // A read by path or an import of a subpath of the package can read any data file with no `catalog`.
  if (/catalog\/src\/data|@wirelab\/catalog\//.test(text)) return undefined;
  // A relative JSON import can resolve into the data of the catalog.
  for (const match of text.matchAll(/\bfrom\s*["'](\.{1,2}\/[^"']*\.json)["']/g)) {
    if (posix.join(posix.dirname(path), match[1] ?? "").startsWith(CATALOG_DATA)) return undefined;
  }
  if (/\bimport\s*\*\s*as\s+[\w$]+\s+from\s*"@wirelab\/catalog"/.test(text)) return undefined;
  for (const match of text.matchAll(/\bimport\s*(type\s+)?\{([^}]*)\}\s*from\s*"@wirelab\/catalog"/g)) {
    if (match[1] !== undefined) continue;
    const names = (match[2] ?? "").split(",").map((name) => name.trim());
    if (names.some((name) => name !== "" && name !== "catalog" && !name.startsWith("type "))) return undefined;
  }
  const code = codeOf(text);
  // A name after one dot is a member of another value. A name after the three dots of a spread is the value itself.
  if (/(?<![\w$])(?<![^.]\.)catalog\b(?!\s*\??\.\s*[A-Za-z_$])/.test(code) || /(?<![\w$])(?<![^.]\.)Catalog\b/.test(code)) return undefined;
  for (const match of code.matchAll(/(?<![\w$])(?<![^.]\.)catalog\s*\??\.\s*([A-Za-z_$][\w$]*)/g)) if (match[1] !== undefined) tables.add(match[1]);
  return tables;
}

/** This function gives `work` with a memory: a second call with the same key gives the first result. */
function remember<T>(work: (key: string) => T): (key: string) => T {
  const known = new Map<string, { readonly value: T }>();
  return (key) => {
    const entry = known.get(key) ?? { value: work(key) };
    known.set(key, entry);
    return entry.value;
  };
}

/**
 * This function gives the code of `text` with no comments, no text of strings and no import statements, so only code
 * names stay. The code in `${}` of a template stays. A regular expression literal stays as code. With `keepStrings`, the
 * function removes only the comments.
 */
export function codeOf(text: string, keepStrings = false): string {
  let code = "";
  // The open templates: each entry is the depth of braces of the code in its `${}`.
  const templates: number[] = [];
  let at = 0;
  /** This function skips a string or the text of a template from `at` to its end. It gives true at `${`. */
  const skipText = (quote: string): boolean => {
    while (at < text.length) {
      const char = text[at] ?? "";
      if (char === "\\") at += 2;
      else if (char === quote) {
        at += 1;
        return false;
      } else if (quote === "`" && char === "$" && text[at + 1] === "{") {
        at += 2;
        return true;
      } else if (quote !== "`" && char === "\n") return false;
      else at += 1;
    }
    return false;
  };
  while (at < text.length) {
    const char = text[at] ?? "";
    const next = text[at + 1];
    if (char === "/" && next === "/") {
      while (at < text.length && text[at] !== "\n") at += 1;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 2;
      code += " ";
    } else if (char === '"' || char === "'") {
      const start = at;
      at += 1;
      skipText(char);
      code += keepStrings ? text.slice(start, at) : '""';
    } else if (char === "`" || (char === "}" && templates.at(-1) === 0)) {
      if (char === "}") templates.pop();
      const start = at;
      at += 1;
      const open = skipText("`");
      code += keepStrings ? text.slice(start, at) : "``";
      if (open) {
        templates.push(0);
        code += " ";
      }
    } else {
      if (templates.length > 0 && (char === "{" || char === "}")) templates[templates.length - 1] = (templates.at(-1) ?? 0) + (char === "{" ? 1 : -1);
      code += char;
      at += 1;
    }
  }
  return keepStrings ? code : code.replace(/\bimport\s[^;]*?\bfrom\s*""\s*;?/g, " ");
}

/** This function gives the table of the catalog of a data file: `class-dimensions.json` gives `classDimensions`. */
export function tableOf(path: string): string {
  return posix.basename(path, ".json").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/** This function gives the entries of the text of a data file of the catalog, or undefined for a file that is not a list. */
function entriesOf(text: string | undefined): unknown[] | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** This function gives the classes of each finding in the entries of `finding-classes.json`. */
function findingLinks(entries: readonly unknown[]): Map<string, string[]> {
  const links = new Map<string, string[]>();
  for (const entry of entries) {
    const { finding, class: id } = (entry ?? {}) as { finding?: unknown; class?: unknown };
    if (typeof finding === "string" && typeof id === "string") links.set(finding, [...(links.get(finding) ?? []), id]);
  }
  return links;
}

/**
 * This function gives the classes of an entry of the catalog. These are each class id (`C017`) in the entry. They are
 * also the classes of each finding id (`F0001`) in the entry. An entry with no class gives an empty set.
 */
function classesOf(entry: unknown, links: ReadonlyMap<string, readonly string[]>): Set<string> {
  const classes = new Set<string>();
  const next: unknown[] = [entry];
  while (next.length > 0) {
    const value = next.pop();
    if (typeof value === "string") {
      if (/^C\d{3}$/.test(value)) classes.add(value);
      if (/^F\d{4}$/.test(value)) for (const id of links.get(value) ?? []) classes.add(id);
    } else if (value !== null && typeof value === "object") next.push(...Object.values(value));
  }
  return classes;
}

/** The data files of the catalog before and after a change. */
export interface CatalogData {
  /** Each changed data file and `finding-classes.json` before the change. A file that is not in it is new. */
  readonly before: ReadonlyMap<string, string>;
  /** Each changed data file and `finding-classes.json` after the change. A file that is not in it is removed. */
  readonly after: ReadonlyMap<string, string>;
}

/**
 * This function gives the classes whose entries a change of the data file `path` adds, changes or removes. It gives
 * undefined when the change can alter each class. Examples are a new file, a removed file and a file that is not a
 * list. A changed entry with no class is a different example. An entry counts as changed when its text is in one version and not in the other.
 */
export function changedClasses(path: string, data: CatalogData): Set<string> | undefined {
  const before = entriesOf(data.before.get(path));
  const after = entriesOf(data.after.get(path));
  const linksBefore = entriesOf(data.before.get(FINDING_CLASSES));
  const linksAfter = entriesOf(data.after.get(FINDING_CLASSES));
  if (before === undefined || after === undefined || linksBefore === undefined || linksAfter === undefined) return undefined;
  const links = findingLinks([...linksBefore, ...linksAfter]);
  const count = new Map<string, number>();
  for (const entry of before) count.set(JSON.stringify(entry), (count.get(JSON.stringify(entry)) ?? 0) + 1);
  for (const entry of after) count.set(JSON.stringify(entry), (count.get(JSON.stringify(entry)) ?? 0) - 1);
  const classes = new Set<string>();
  for (const [text, times] of count) {
    if (times === 0) continue;
    const own = classesOf(JSON.parse(text) as unknown, links);
    if (own.size === 0) return undefined;
    for (const id of own) classes.add(id);
  }
  return classes;
}

/** The input of `armReach`. */
/** The workflow of the arm jobs. */
export const RIG_WORKFLOW = ".github/workflows/rig-arms.yml";

/** The lockfile of the workspace. */
export const LOCKFILE = "pnpm-lock.yaml";

/**
 * The parts of the entry `/lockfile` of `@mark1russell7/package-id` that `lockVerdict` uses. The plan job installs the
 * entry with `npm install --no-save`, because the job has no install of the workspace.
 */
export interface LockReader {
  parsePnpmLock(text: string): unknown;
  closureChange(before: unknown, after: unknown, roots: readonly string[]): { settings: readonly string[]; importers: readonly string[]; packages: readonly { purl: string; kind: string }[] };
  closureChanged(change: { settings: readonly string[]; importers: readonly string[]; packages: readonly unknown[] }): boolean;
}

/** The verdict of a change of the lockfile for the closure of the rig, with the lines that tell why. */
export interface LockVerdict {
  /** True when the change alters a setting, an importer or a package of the closure of the importer of the rig. */
  readonly changed: boolean;
  readonly lines: readonly string[];
}

/**
 * This function gives the verdict of a change of the lockfile from `before` to `after` for the closure of the rig. The
 * closure is the importer `packages/rig`, the importers that it links and each package that they reach. The arm job
 * installs the whole workspace, but the probe of an arm loads only this closure.
 */
export function lockVerdict(reader: LockReader, before: string, after: string): LockVerdict {
  const change = reader.closureChange(reader.parsePnpmLock(before), reader.parsePnpmLock(after), [RIG]);
  const changed = reader.closureChanged(change);
  const lines = [
    `The change of ${LOCKFILE} ${changed ? "alters" : "does not alter"} the closure of ${RIG}.`,
    ...change.settings.map((one) => `  setting ${one}`),
    ...change.importers.map((one) => `  importer ${one}`),
    ...change.packages.slice(0, 20).map((one) => `  ${one.kind} ${one.purl}`),
    ...(change.packages.length > 20 ? [`  and ${String(change.packages.length - 20)} more packages`] : []),
  ];
  return { changed, lines };
}

/**
 * The files and folders at the root that an arm job does not read, each with its reason. A folder ends with `/`. A path
 * of this list still reaches an arm when a source file of the closure of the arm names it.
 */
export const INERT_ROOT: Readonly<Record<string, string>> = {
  "renovate.json": "Only the Renovate app reads it.",
  LICENSE: "No code reads it.",
  ".gitignore": "A checkout writes each file of the commit. This file changes no file of the commit.",
  "ste.config.json": "Only the prose lint reads it.",
  ".dependency-cruiser.ts": "Only the import lint reads it.",
  "tsconfig.scripts.json": "Only the type check of the root scripts reads it.",
  "docs/": "The pnpm workspace has only `packages/*`, and the arm job starts no root script.",
  "notes/": "It has text and patches that wait for a person. No job reads it.",
  "repros/": "The pnpm workspace has only `packages/*`, so the install of an arm does not read it.",
  "scripts/": "The arm job starts no root script.",
};

/**
 * This function gives the folders of the packages that the rig uses through `workspace:`, and the folder of the rig. It
 * follows each `workspace:` dependency of each such package. `manifests` has the `package.json` of each folder of
 * `packages`.
 */
export function workspaceFolders(manifests: ReadonlyMap<string, string>): Set<string> {
  const folders = new Map<string, { folder: string; uses: string[] }>();
  for (const [path, text] of manifests) {
    const manifest = JSON.parse(text) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const pins = { ...manifest.dependencies, ...manifest.devDependencies };
    const uses = Object.entries(pins)
      .filter(([, pin]) => pin.startsWith("workspace:"))
      .map(([name]) => name);
    if (manifest.name !== undefined) folders.set(manifest.name, { folder: posix.dirname(path), uses });
  }
  const seen = new Set<string>([RIG]);
  const next = [...folders.values()].filter((one) => one.folder === RIG);
  while (next.length > 0) {
    const one = next.pop();
    for (const name of one?.uses ?? []) {
      const used = folders.get(name);
      if (used !== undefined && !seen.has(used.folder)) {
        seen.add(used.folder);
        next.push(used);
      }
    }
  }
  return seen;
}

/**
 * This function tells if a change of `path`, a path outside the rig, can alter an arm job. The manifest of each package
 * is an input of the install. The other files of a package count only when the rig uses the package. Each other
 * workflow and each path of `INERT_ROOT` count only when `named` is true. Each other path can alter an arm job.
 */
export function reachesFromOutside(path: string, workspace: ReadonlySet<string> | undefined, named: boolean): boolean {
  const folder = /^packages\/[^/]+/.exec(path)?.[0];
  if (folder !== undefined) return workspace === undefined || path === `${folder}/package.json` || workspace.has(folder) || named;
  if (path.startsWith(".github/workflows/")) return path === RIG_WORKFLOW || named;
  const inert = Object.keys(INERT_ROOT).some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));
  return !inert || named;
}

/**
 * This function tells if the code or a string of a file of `paths` names `path`. A comment does not count. The name is
 * the file name of `path`, or the entry of `INERT_ROOT` of its folder.
 */
export function namesPath(texts: ReadonlyMap<string, string>, paths: Iterable<string>, path: string): boolean {
  return codeOfPaths(texts, paths).includes(nameOf(path));
}

/** This function gives the name of `path` that a file names (`namesPath`). */
const nameOf = (path: string): string => Object.keys(INERT_ROOT).find((one) => one.endsWith("/") && path.startsWith(one)) ?? posix.basename(path);

/**
 * This function gives the code and the strings of the files `paths`, with a line break between two files. A name has
 * no line break, so a name in this text is a name in one file.
 */
const codeOfPaths = (texts: ReadonlyMap<string, string>, paths: Iterable<string>): string =>
  [...paths].map((one) => codeOf(texts.get(one) ?? "", true)).join("\n");

export interface ReachInput {
  /** The arms after the change. */
  readonly arms: readonly Arm[];
  /** The arms before the change, or undefined when the file of the arms is new. */
  readonly baseArms: readonly Arm[] | undefined;
  /** The paths of the repository that the change adds, changes or removes. */
  readonly changed: readonly string[];
  /** Each `.ts` file of `packages/rig/src` after the change: its path in the repository and its text. */
  readonly texts: ReadonlyMap<string, string>;
  /**
   * Each changed `.ts` file of `packages/rig/src` before the change, with its text. A file that is not in it is new.
   * Without this map, no file counts as a file with only types.
   */
  readonly baseTexts?: ReadonlyMap<string, string>;
  /** The changed data files of the catalog before and after the change. Without it, a change of the data reaches each arm. */
  readonly catalog?: CatalogData;
  /**
   * The `package.json` of each folder of `packages` after the change, with its path. Without it, each path outside the
   * rig reaches each arm.
   */
  readonly manifests?: ReadonlyMap<string, string>;
  /**
   * The verdict of a change of the lockfile for the closure of the rig (`lockVerdict`). Without it, a change of the
   * lockfile reaches each arm.
   */
  readonly lock?: Pick<LockVerdict, "changed">;
}

/**
 * This function gives each arm that the change reaches, with the changed paths that reach it, in the order of the arms.
 * A change of a data file of the catalog reaches an arm when two conditions are true. The closure of the arm reads the
 * table of the file. The change alters an entry of the class of the arm (`changedClasses`). A path outside the rig reaches an arm when
 * `reachesFromOutside` is true. Each other path of the rig reaches each arm.
 */
export function armReach(input: ReachInput): Map<string, string[]> {
  const { arms, baseArms, changed, texts, baseTexts, catalog, manifests, lock } = input;
  const workspace = manifests === undefined ? undefined : workspaceFolders(manifests);
  const onlyTypes = (path: string): boolean => {
    const after = texts.get(path);
    const before = baseTexts?.get(path);
    return baseTexts !== undefined && after !== undefined && typesOnly(after) && (before === undefined || typesOnly(before));
  };
  const graph = graphOf(texts, arms);
  const closures = new Map(arms.map((arm) => [arm.id, closureOf(arm, graph)]));
  const reach = new Map<string, string[]>(arms.map((arm) => [arm.id, []]));
  // The source files whose code names each name, found once for all arms. A path outside the rig counts when the closure
  // of the arm has one of these files (`namesPath`). A search of the code of each closure costs more with each arm.
  const codeOfFile = remember((path) => codeOfPaths(texts, [path]));
  const namersOf = remember((name) => [...texts.keys()].filter((path) => codeOfFile(path).includes(name)));
  // The scan of a file does not change with the arm or with the changed path, so each file and each closure has one scan.
  const tablesOf = remember((path) => fileTables(path, texts.get(path) ?? ""));
  const tablesOfArm = remember((id) => catalogTables(texts, closures.get(id) ?? [], tablesOf));
  const add = (arm: Arm, path: string): void => {
    reach.get(arm.id)?.push(path);
  };
  for (const path of changed) {
    if (path === ARMS_FILE) {
      // A different order of the keys also counts as a change. That gives one more arm, never one less.
      for (const arm of arms) {
        const before = baseArms?.find((one) => one.id === arm.id);
        if (before === undefined || JSON.stringify(before) !== JSON.stringify(arm)) add(arm, path);
      }
    } else if (path === LOCKFILE && lock?.changed === false) {
      // The change alters no package of the closure of the rig, so the install of each arm loads the same code.
      continue;
    } else if (path.endsWith(".md")) {
      // No code of the rig or of its workspace packages reads Markdown.
      continue;
    } else if (path.startsWith(`${RIG}/arms/`)) {
      for (const arm of arms) if (arm.patch !== undefined && `${RIG}/${arm.patch}` === path) add(arm, path);
    } else if (path.startsWith(`${RIG}/src/`) && path.endsWith(".ts")) {
      // A file with only types before and after the change emits no JavaScript, so it alters no arm.
      if (onlyTypes(path)) continue;
      for (const arm of arms) if (closures.get(arm.id)?.has(path) === true) add(arm, path);
    } else if (catalog !== undefined && path.startsWith(CATALOG_DATA) && path.endsWith(".json")) {
      const classes = changedClasses(path, catalog);
      for (const arm of arms) {
        const tables = tablesOfArm(arm.id);
        if (tables !== undefined && !tables.has(tableOf(path))) continue;
        if (classes === undefined || classes.has(arm.class)) add(arm, path);
      }
    } else if (path.startsWith(`${RIG}/`) || manifests === undefined) {
      for (const arm of arms) add(arm, path);
    } else {
      const paths = namersOf(nameOf(path));
      for (const arm of arms) {
        const closure = closures.get(arm.id);
        if (reachesFromOutside(path, workspace, paths.some((one) => closure?.has(one) === true))) add(arm, path);
      }
    }
  }
  return new Map([...reach].filter(([, paths]) => paths.length > 0));
}

/** One read of a table of the catalog in the run of an arm. The files of the stack have the innermost file first. */
export interface TableRead {
  readonly table: string;
  readonly files: readonly string[];
}

/** The result of `readsOutsideScan`. */
export interface ReadCheck {
  /** The tables that the scan gives for the arm, or undefined when the closure of the arm can read any table. */
  readonly scanned: ReadonlySet<string> | undefined;
  /** The tables that the arm read. */
  readonly read: ReadonlySet<string>;
  /** The reads of the arm whose table is not in `scanned`. */
  readonly outside: readonly TableRead[];
  /** The count of the reads of other files of the run. They do not count for the arm. */
  readonly others: number;
}

/**
 * This function compares the reads of the catalog in the run of `arm` with the tables that the static scan gives for it.
 * The files of a read are paths of the repository. The arm job starts each test file of `src/probes`, so the record also
 * has the reads of other arms. A read counts for the arm when its stack has no file of the rig. It also counts when the
 * stack has a file of the closure, or a file that no source of the rig imports. A worker starts such an entry by its URL.
 *
 * There is one exception: a read that a test file or a test setup file outside the closure started. It counts only when the
 * file that read the table is in the closure. A different file of the closure on the stack is only a shared function, for example
 * `observeCheck`. A test of the arm has no such file outside the closure on its stack, so the check loses no read of the arm.
 */
export function readsOutsideScan(arm: Arm, arms: readonly Arm[], texts: ReadonlyMap<string, string>, reads: Iterable<TableRead>): ReadCheck {
  const graph = graphOf(texts, arms);
  const closure = closureOf(arm, graph);
  const scanned = catalogTables(texts, closure);
  const imported = new Set([...graph.imports.values()].flat());
  const read = new Set<string>();
  const outside: TableRead[] = [];
  let others = 0;
  for (const one of reads) {
    const rig = one.files.filter((path) => path.startsWith(`${RIG}/src/`));
    const entry = (path: string): boolean => !imported.has(path) && !path.endsWith(".test.ts");
    const otherTest = rig.some((path) => startsTests(path) && !closure.has(path));
    // The stack has the innermost file first, so the first file of the rig is the file that read the table.
    const reader = rig[0];
    const ofArm = otherTest ? reader !== undefined && closure.has(reader) : rig.some((path) => closure.has(path));
    if (rig.length > 0 && !ofArm && !rig.some(entry)) {
      others += 1;
      continue;
    }
    read.add(one.table);
    if (scanned !== undefined && !scanned.has(one.table)) outside.push(one);
  }
  return { scanned, read, outside, others };
}

/** One row of the matrix of the workflow: one arm and one kind. */
export interface ArmRow {
  readonly id: string;
  readonly kind: "base" | "fixed";
  readonly repository: string;
  readonly commit: string;
  readonly patch: string;
  readonly build: string;
  readonly folder: string;
  readonly copy: string;
  readonly package: string;
  /** The folders of the sparse checkout, one on each line. An empty text checks out all files. */
  readonly sparse: string;
  /** The text `true` when the arm also operates at the rung `container`, and an empty text when it does not. */
  readonly container: string;
}

/** This function gives the rows of the matrix of `arms`: the kind `base` and the kind `fixed` of each arm. */
export function armRows(arms: readonly Arm[]): ArmRow[] {
  return arms.flatMap((arm) =>
    (["base", "fixed"] as const).map((kind) => ({
      id: arm.id,
      kind,
      repository: arm.repository,
      commit: kind === "base" ? arm.base : (arm.fix ?? arm.base),
      patch: kind === "fixed" ? (arm.patch ?? "") : "",
      build: arm.build,
      folder: arm.folder,
      copy: arm.copy.join(" "),
      package: arm.package,
      sparse: (arm.sparse ?? []).join("\n"),
      container: arm.rungs?.includes("container") === true ? "true" : "",
    })),
  );
}

/**
 * The files that alter the install of an arm job or its steps. They have no code that the probe of an arm loads.
 */
const INSTALL_FILES: readonly string[] = [LOCKFILE, RIG_WORKFLOW, "package.json", "pnpm-workspace.yaml", ".npmrc"];

/**
 * This function tells if `path` is an input of the install only. Such a path is a file of `INSTALL_FILES`, or the manifest
 * of a package that the rig does not use. The manifest of the rig has the pins of the targets, so it is not such a path.
 */
export function installOnly(path: string, workspace: ReadonlySet<string>): boolean {
  const folder = /^(packages\/[^/]+)\/package\.json$/.exec(path)?.[1];
  return INSTALL_FILES.includes(path) || (folder !== undefined && !workspace.has(folder));
}

/** The rows of the matrix of a change. `smoke` is true when the rows are the smoke run, not each arm that the change reaches. */
export interface ArmPlan {
  readonly rows: ArmRow[];
  readonly smoke: boolean;
}

/**
 * This function gives the arm jobs of a change from its reach (`armReach`). The plan is the smoke run (`smokeRows`) when
 * each path of the reach is an input of the install only (`installOnly`). One arm finds a break of the install, and the
 * nightly starts each arm. When a different path also reaches an arm, the plan has each arm of the reach.
 */
export function planOf(arms: readonly Arm[], reach: ReadonlyMap<string, readonly string[]>, manifests: ReadonlyMap<string, string>): ArmPlan {
  const rows = armRows(arms.filter((arm) => reach.has(arm.id)));
  const workspace = workspaceFolders(manifests);
  const smoke = rows.length > 0 && [...reach.values()].every((paths) => paths.every((path) => installOnly(path, workspace)));
  return { rows: smoke ? smokeRows(rows) : rows, smoke };
}

/**
 * This function gives the rows of the one arm of the smoke run of `rig-arms.yml`. That arm is the first arm with the
 * rung `container`. When no arm has that rung, it is the first arm. `planOf` tells which change starts the smoke run.
 */
export function smokeRows<T extends Pick<ArmRow, "id" | "container">>(rows: readonly T[]): T[] {
  const id = (rows.find((row) => row.container === "true") ?? rows[0])?.id;
  return rows.filter((row) => row.id === id);
}

/** The input of `stampPaths`. */
export interface StampInput {
  /** The arms of the commit of the stamp. */
  readonly arms: readonly Arm[];
  /** Each `.ts` file of `packages/rig/src`, with its path in the repository and its text. */
  readonly texts: ReadonlyMap<string, string>;
  /** The `package.json` of each folder of `packages`, with its path. */
  readonly manifests: ReadonlyMap<string, string>;
  /** The paths of each commit of the stamp. A path of this list that the code of an arm names stays in the stamp. */
  readonly files: Iterable<string>;
}

/**
 * This function gives the patterns of the inputs of an arm job, for the stamp of a pass (the action `pass-stamp` of the
 * template). Each pattern has the meaning of `on.pull_request.paths`, and the last pattern that matches a path decides.
 * The patterns keep each path that `armReach` can count. So two runs with the same kept files give the same arm jobs.
 */
export function stampPaths(input: StampInput): string[] {
  const { arms, texts, manifests } = input;
  const files = [...new Set(input.files)].sort();
  const workspace = workspaceFolders(manifests);
  const graph = graphOf(texts, arms);
  // The union of the closures of the arms. A file of the rig that is in no closure can name a path, for example the list
  // INERT_ROOT of this file, and that alters no arm.
  const read = [...new Set(arms.flatMap((arm) => [...closureOf(arm, graph)]))];
  const code = codeOfPaths(texts, read);
  const named = (path: string): boolean => code.includes(nameOf(path));
  // The patterns that leave out the folder `folder`, other than the paths `keep` and each path that the code names. A path
  // with a glob character is not an exact pattern, so then the stamp keeps the whole folder.
  const outside = (folder: string, keep: readonly string[]): string[] => {
    const kept = [...new Set([...keep, ...files.filter((path) => path.startsWith(folder) && named(path))])];
    return kept.some((path) => /[*?]/.test(path) || path.startsWith("!")) ? [] : [`!${folder}**`, ...kept];
  };
  const patterns = ["**"];
  const folders = new Set([...manifests.keys(), ...files].map((path) => /^packages\/[^/]+/.exec(path)?.[0]).filter((one) => one !== undefined));
  for (const folder of [...folders].sort()) if (!workspace.has(folder)) patterns.push(...outside(`${folder}/`, [`${folder}/package.json`]));
  patterns.push(...outside(".github/workflows/", [RIG_WORKFLOW]));
  for (const entry of Object.keys(INERT_ROOT)) {
    const folder = entry.endsWith("/");
    if (folder ? !named(`${entry}x`) : !named(entry)) patterns.push(folder ? `!${entry}**` : `!${entry}`);
  }
  // No code of the rig or of its workspace packages reads Markdown (`armReach`).
  patterns.push("!**/*.md");
  return patterns;
}

/**
 * This function gives the patterns of the paths that start the plan of `rig-arms.yml`, from the patterns of the stamp
 * (`stampPaths`). They keep each path that `armReach` can count, other than the lockfile and the workflow. The step
 * `smoke` of the workflow starts the plan for these two files.
 */
export function startPaths(stamp: readonly string[]): string[] {
  return [...stamp, `!${LOCKFILE}`, `!${RIG_WORKFLOW}`];
}
