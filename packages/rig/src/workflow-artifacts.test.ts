import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The rule of the artifact names of the workflows. A download step takes the artifacts of its run by a name or by a
 * pattern. A rerun of a job also sees the artifacts of the earlier attempt of the run. Thus a pattern that matches an
 * upload of its own job takes an earlier output of that job. The job reads of `rig-arms.yml` had this fault.
 *
 * The rule: no download of a job matches an upload of the same job. Each upload that a download matches comes from a
 * job that the job needs. Each download matches at least one such upload.
 *
 * The workspace has no YAML package for the rig, and a new package changes the lockfile. So this file has a reader of
 * the subset of YAML that the workflows use: block mappings, block sequences, flow sequences of plain values, quoted
 * values, block scalars and comments.
 */

/** A value of the YAML subset. */
type Yaml = string | null | readonly Yaml[] | { readonly [key: string]: Yaml };

/** One line of a document: its indent, its text with no comment, and the text of its block scalar. */
interface Line {
  readonly indent: number;
  readonly text: string;
  readonly block?: string;
}

/** This function gives `text` with no comment. A `#` starts a comment at the start or after a space, outside quotes. */
function withoutComment(text: string): string {
  let quote = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at] ?? "";
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#" && (at === 0 || text[at - 1] === " ")) {
      return text.slice(0, at).trimEnd();
    }
  }
  return text.trimEnd();
}

/** The indicator of a block scalar at the end of a line, after a key or a dash. */
const BLOCK = /(^|:\s+|^-\s+)[|>][-+]?\d*$/;

/** This function gives the lines of `source`. The lines of a block scalar become the field `block` of their key. */
function linesOf(source: string): Line[] {
  const raw = source.replaceAll("\r\n", "\n").split("\n");
  const lines: Line[] = [];
  for (let at = 0; at < raw.length; at++) {
    const line = raw[at] ?? "";
    const indent = line.length - line.trimStart().length;
    const text = withoutComment(line.trim());
    if (text === "" || text === "---") continue;
    if (!BLOCK.test(text)) {
      lines.push({ indent, text });
      continue;
    }
    // The lines of a block scalar have a larger indent than the mapping or the sequence of their key. A key after a dash
    // has the indent of the text after the dash.
    const parent = /^-\s+[^|>]/.test(text) ? indent + text.length - text.replace(/^-\s+/, "").length : indent;
    const body: string[] = [];
    while (at + 1 < raw.length) {
      const next = raw[at + 1] ?? "";
      if (next.trim() !== "" && next.length - next.trimStart().length <= parent) break;
      body.push(next);
      at++;
    }
    const margin = Math.min(...body.filter((one) => one.trim() !== "").map((one) => one.length - one.trimStart().length));
    lines.push({ indent, text: text.replace(/[|>][-+]?\d*$/, "").trimEnd(), block: body.map((one) => one.slice(margin)).join("\n").trim() });
  }
  return lines;
}

/** This function gives the value of a plain, quoted or flow scalar. */
function scalarOf(text: string): Yaml {
  if (text === "" || text === "~" || text === "null") return null;
  if (text === "{}") return {};
  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    return inner === "" ? [] : inner.split(",").map((one) => scalarOf(one.trim()));
  }
  if (text.length >= 2 && (text[0] === '"' || text[0] === "'") && text.endsWith(text[0])) return text.slice(1, -1);
  return text;
}

/** The key and the rest of a line of a mapping. A key has no colon. */
const ENTRY = /^("[^"]*"|'[^']*'|[^:"'\s][^:]*?):(?:\s+(.*))?$/;

/** This function reads the node of `lines` that starts at `start` with the indent `indent`. It gives the node and the next line. */
function nodeOf(lines: Line[], start: number, indent: number): [Yaml, number] {
  const first = lines[start];
  if (first === undefined || first.indent < indent) return [null, start];
  if (first.text === "-" || first.text.startsWith("- ")) {
    const items: Yaml[] = [];
    let at = start;
    for (let line = lines[at]; line !== undefined && line.indent === first.indent && (line.text === "-" || line.text.startsWith("- ")); line = lines[at]) {
      const rest = line.text.slice(1).trimStart();
      if (rest === "" && line.block === undefined) {
        const [item, next] = nodeOf(lines, at + 1, first.indent + 1);
        items.push(item);
        at = next;
      } else if (ENTRY.test(rest)) {
        // A mapping that starts on the line of the dash. Its keys have the indent of the text after the dash.
        lines[at] = { indent: first.indent + line.text.length - rest.length, text: rest, ...(line.block === undefined ? {} : { block: line.block }) };
        const [item, next] = nodeOf(lines, at, first.indent + 1);
        items.push(item);
        at = next;
      } else {
        items.push(line.block ?? scalarOf(rest));
        at++;
      }
    }
    return [items, at];
  }
  const map: Record<string, Yaml> = {};
  let at = start;
  for (let line = lines[at]; line !== undefined && line.indent === first.indent && !line.text.startsWith("- "); line = lines[at]) {
    const match = ENTRY.exec(line.text);
    if (match === null) throw new Error(`The reader cannot read the line "${line.text}".`);
    const key = String(scalarOf(match[1] ?? ""));
    const rest = match[2] ?? "";
    at++;
    if (line.block !== undefined) {
      map[key] = line.block;
    } else if (rest !== "") {
      // A plain value can go on in the lines with a larger indent.
      let value = rest;
      for (let next = lines[at]; next !== undefined && next.indent > line.indent; next = lines[at]) {
        value += ` ${next.text}`;
        at++;
      }
      map[key] = scalarOf(value);
    } else {
      const next = lines[at];
      const child = next !== undefined && (next.indent > line.indent || (next.indent === line.indent && next.text.startsWith("- ")));
      const [value, after]: [Yaml, number] = child ? nodeOf(lines, at, line.indent) : [null, at];
      map[key] = value;
      at = after;
    }
  }
  return [map, at];
}

/** This function reads a YAML document of the subset of this file. */
function readYaml(source: string): Yaml {
  const lines = linesOf(source);
  const [node, next] = nodeOf(lines, 0, 0);
  if (next !== lines.length) throw new Error(`The reader stops at the line "${lines[next]?.text ?? ""}".`);
  return node;
}

/** This function gives `node` as a mapping, or an empty mapping. */
const mapOf = (node: Yaml | undefined): { readonly [key: string]: Yaml } => (node !== null && typeof node === "object" && !Array.isArray(node) ? (node as { readonly [key: string]: Yaml }) : {});

/** This function gives `node` as a list, or an empty list. */
const listOf = (node: Yaml | undefined): readonly Yaml[] => (Array.isArray(node) ? node : []);

/** One token of a glob: a literal character, `?` or `*`. */
type Token = { readonly kind: "char"; readonly char: string } | { readonly kind: "one" } | { readonly kind: "any" };

/**
 * This function gives the tokens of a glob of an artifact name. An expression `${{ ... }}` can give any text, so it is
 * `*`. The rule supports only `*` and `?`, so another glob character fails the test.
 */
function tokensOf(glob: string): Token[] {
  const text = glob.replace(/\$\{\{.*?\}\}/g, "*");
  if (/[[\]{}!]/.test(text) || text.includes("**")) throw new Error(`The rule does not read the glob "${glob}".`);
  return [...text].map((char): Token => (char === "*" ? { kind: "any" } : char === "?" ? { kind: "one" } : { kind: "char", char }));
}

/** This function tells if one name matches the two globs `a` and `b`. */
function globsMeet(a: string, b: string): boolean {
  const x = tokensOf(a);
  const y = tokensOf(b);
  const memo = new Map<string, boolean>();
  const meet = (i: number, j: number): boolean => {
    const key = `${String(i)} ${String(j)}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    const p = x[i];
    const q = y[j];
    let result: boolean;
    if (p === undefined && q === undefined) result = true;
    else if (p?.kind === "any") result = meet(i + 1, j) || (q !== undefined && meet(i, j + 1));
    else if (q?.kind === "any") result = meet(i, j + 1) || (p !== undefined && meet(i + 1, j));
    else if (p === undefined || q === undefined) result = false;
    else result = (p.kind === "one" || q.kind === "one" || p.char === q.char) && meet(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return meet(0, 0);
}

/** The artifact steps of one job: the name of each upload, the name or the pattern of each download, and the jobs that it needs. */
interface ArtifactJob {
  readonly id: string;
  readonly needs: readonly string[];
  readonly uploads: readonly string[];
  readonly downloads: readonly string[];
}

/** This function gives the artifact steps of each job of the workflow `source`. A download from another run does not count. */
function artifactJobs(source: string): ArtifactJob[] {
  return Object.entries(mapOf(mapOf(readYaml(source))["jobs"])).map(([id, node]) => {
    const job = mapOf(node);
    const needs = job["needs"];
    const steps = listOf(job["steps"]).map(mapOf);
    const uses = (step: { readonly [key: string]: Yaml }, action: string): boolean => typeof step["uses"] === "string" && step["uses"].startsWith(`actions/${action}@`);
    const field = (step: { readonly [key: string]: Yaml }, key: string): string | undefined => {
      const value = mapOf(step["with"])[key];
      return typeof value === "string" ? value : undefined;
    };
    return {
      id,
      needs: typeof needs === "string" ? [needs] : listOf(needs).map(String),
      // The action upload-artifact gives the name "artifact" to an upload with no name.
      uploads: steps.filter((step) => uses(step, "upload-artifact")).map((step) => field(step, "name") ?? "artifact"),
      // A download with no name and no pattern takes each artifact of the run.
      downloads: steps
        .filter((step) => uses(step, "download-artifact") && field(step, "run-id") === undefined)
        .map((step) => field(step, "name") ?? field(step, "pattern") ?? "*"),
    };
  });
}

/** This function gives each break of the rule of the artifact names in the workflow `source`. */
function artifactProblems(source: string): string[] {
  const jobs = artifactJobs(source);
  const byId = new Map(jobs.map((job) => [job.id, job]));
  /** This function gives each job that `id` needs, also through other jobs. */
  const before = (id: string, seen = new Set<string>()): Set<string> => {
    for (const need of byId.get(id)?.needs ?? []) {
      if (seen.has(need)) continue;
      seen.add(need);
      before(need, seen);
    }
    return seen;
  };
  const problems: string[] = [];
  for (const job of jobs) {
    const needed = before(job.id);
    for (const download of job.downloads) {
      let found = 0;
      for (const other of jobs) {
        for (const upload of other.uploads.filter((name) => globsMeet(download, name))) {
          if (other.id === job.id) problems.push(`${job.id}: the download "${download}" matches the upload "${upload}" of the same job.`);
          else if (!needed.has(other.id)) problems.push(`${job.id}: the download "${download}" matches the upload "${upload}" of ${other.id}, a job that it does not need.`);
          else found++;
        }
      }
      if (found === 0) problems.push(`${job.id}: the download "${download}" matches no upload of a job that it needs.`);
    }
  }
  return problems;
}

const workflows = fileURLToPath(new URL("../../../.github/workflows/", import.meta.url));

describe("the reader of the YAML subset", () => {
  it("reads mappings, sequences, flow lists, quotes, block scalars and comments", () => {
    const text = [
      "# a comment",
      "on:",
      "  pull_request:",
      "    types: [opened, synchronize]",
      "jobs:",
      "  one:",
      "    needs: [a, b]",
      "    permissions: {}",
      "    steps:",
      "      - uses: actions/upload-artifact@abc # v7",
      "        with:",
      "          name: 'x-${{ matrix.id }}'",
      "          path: |",
      "            first",
      "            # not a comment",
      "      - name: Run",
      "        run: |",
      "          echo a",
      "        if: a &&",
      "          b",
      "      -",
      "        name: Empty",
      "  two:",
      "    needs: one",
      "    steps:",
      "    - run: echo b",
    ].join("\n");
    expect(readYaml(text)).toEqual({
      on: { pull_request: { types: ["opened", "synchronize"] } },
      jobs: {
        one: {
          needs: ["a", "b"],
          permissions: {},
          steps: [
            { uses: "actions/upload-artifact@abc", with: { name: "x-${{ matrix.id }}", path: "first\n# not a comment" } },
            { name: "Run", run: "echo a", if: "a && b" },
            { name: "Empty" },
          ],
        },
        two: { needs: "one", steps: [{ run: "echo b" }] },
      },
    });
  });

  it("reads each workflow of the repository", () => {
    const files = readdirSync(workflows).filter((name) => name.endsWith(".yml"));
    expect(files).toContain("rig-arms.yml");
    for (const name of files) expect(Object.keys(mapOf(mapOf(readYaml(readFileSync(`${workflows}${name}`, "utf8")))["jobs"])).length, name).toBeGreaterThan(0);
  });
});

describe("the match of two globs", () => {
  it("finds a name that matches the two globs", () => {
    expect(globsMeet("rig-arm-*", "rig-arm-reads")).toBe(true);
    expect(globsMeet("rig-arm-*", "rig-arm-${{ matrix.id }}-${{ matrix.kind }}")).toBe(true);
    expect(globsMeet("a?c", "a*")).toBe(true);
    expect(globsMeet("*-x", "y-*")).toBe(true);
    expect(globsMeet("measures", "measures")).toBe(true);
  });

  it("finds no name where the globs have no common name", () => {
    expect(globsMeet("rig-arm-report-*", "rig-reads-check")).toBe(false);
    expect(globsMeet("rig-arm-report-*", "rig-arm-reads")).toBe(false);
    expect(globsMeet("a?", "a")).toBe(false);
    expect(globsMeet("*-x", "*-y")).toBe(false);
  });

  it("refuses a glob character that the rule does not read", () => {
    expect(() => tokensOf("a-{b,c}")).toThrow(/does not read/);
    expect(() => tokensOf("a/**")).toThrow(/does not read/);
  });
});

describe("the artifact names of the workflows", () => {
  it("find the rerun fault of the job reads before the change", () => {
    // The job reads downloaded "rig-arm-*" and uploaded "rig-arm-reads". A rerun took the earlier report as a report of an arm.
    const before = [
      "jobs:",
      "  arms:",
      "    steps:",
      "      - uses: actions/upload-artifact@a",
      "        with:",
      "          name: rig-arm-${{ matrix.id }}-${{ matrix.kind }}",
      "  reads:",
      "    needs: [arms]",
      "    steps:",
      "      - uses: actions/download-artifact@b",
      "        with:",
      "          pattern: rig-arm-*",
      "      - uses: actions/upload-artifact@a",
      "        with:",
      "          name: rig-arm-reads",
    ].join("\n");
    expect(artifactProblems(before)).toEqual(['reads: the download "rig-arm-*" matches the upload "rig-arm-reads" of the same job.']);
  });

  it("find a download of a job that it does not need, and a download that matches no upload", () => {
    const text = [
      "jobs:",
      "  a:",
      "    steps:",
      "      - uses: actions/upload-artifact@a",
      "        with:",
      "          name: one",
      "  b:",
      "    steps:",
      "      - uses: actions/download-artifact@b",
      "        with:",
      "          name: one",
      "      - uses: actions/download-artifact@b",
      "        with:",
      "          name: two",
    ].join("\n");
    expect(artifactProblems(text)).toEqual([
      'b: the download "one" matches the upload "one" of a, a job that it does not need.',
      'b: the download "one" matches no upload of a job that it needs.',
      'b: the download "two" matches no upload of a job that it needs.',
    ]);
  });

  it("hold in each workflow of the repository", () => {
    for (const name of readdirSync(workflows).filter((one) => one.endsWith(".yml"))) {
      expect(artifactProblems(readFileSync(`${workflows}${name}`, "utf8")), name).toEqual([]);
    }
  });

  it("give the job reads of rig-arms.yml only the reports of the job arms", () => {
    const jobs = artifactJobs(readFileSync(`${workflows}rig-arms.yml`, "utf8"));
    const reads = jobs.find((job) => job.id === "reads");
    expect(reads?.downloads).toEqual(["rig-arm-report-*"]);
    expect(reads?.uploads).toEqual(["rig-reads-check"]);
    expect(jobs.find((job) => job.id === "arms")?.uploads).toEqual(["rig-arm-report-${{ matrix.id }}-${{ matrix.kind }}"]);
  });
});
