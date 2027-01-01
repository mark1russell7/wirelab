import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ARMS_FILE,
  CATALOG_DATA,
  FINDING_CLASSES,
  INERT_ROOT,
  LOCKFILE,
  RIG,
  RIG_WORKFLOW,
  armReach,
  armRows,
  catalogTables,
  changedClasses,
  codeOf,
  cutsTargets,
  importsOf,
  installOnly,
  lockVerdict,
  namesPath,
  planOf,
  type LockReader,
  reachesFromOutside,
  readsOutsideScan,
  smokeRows,
  stampPaths,
  startPaths,
  tableOf,
  targetHomes,
  typesOnly,
  workspaceFolders,
} from "./arm-reach.ts";
import { ARMS, type Arm } from "./arms.ts";

/** The folder of the repository. */
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** Each `.ts` file of `packages/rig/src`, with its path in the repository and its text. */
const texts = new Map(
  execFileSync("git", ["ls-files", `${RIG}/src`], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [path, readFileSync(`${root}${path}`, "utf8")] as const),
);

/** This function gives the ids of the arms that a change of `changed` reaches. */
const reached = (changed: readonly string[], baseArms: readonly Arm[] | undefined = ARMS, arms: readonly Arm[] = ARMS): string[] => [
  ...armReach({ arms, baseArms, changed, texts }).keys(),
];

const all = ARMS.map((arm) => arm.id);
const ofClass = (id: string): string[] => ARMS.filter((arm) => arm.class === id).map((arm) => arm.id);
const src = (path: string): string => `${RIG}/src/${path}`;

describe("the reach of a sample change", () => {
  it("of a target file is the arms of its targets", () => {
    // The session target of stompjs imports its package and version from `stompjs.ts`. The arm of sockjs-client does not
    // leave out the files of other targets, so each target file of the C016 test reaches it.
    expect(reached([src("targets/stompjs.ts")])).toEqual(["sockjs-client-c016", "stompjs-763", "stompjs-c016"]);
    expect(reached([src("targets/stompjs-session.ts")])).toEqual(["sockjs-client-c016", "stompjs-c016"]);
    expect(reached([src("targets/aws-sdk-s3.ts")])).toEqual(["smithy-typescript-2377", "sockjs-client-c016", "smithy-typescript-2376", "xml-builder-c001"]);
  });

  it("of a patch is its arm", () => {
    expect(reached([`${RIG}/arms/hls-js-c001.patch`])).toEqual(["hls-js-c001"]);
  });

  it("of a probe module or the test file of a class is the arms of that class", () => {
    expect(reached([src("probes/c003.ts")])).toEqual(ofClass("C003"));
    expect(reached([src("probes/c016.test.ts")])).toEqual(ofClass("C016"));
    expect(reached([src("probes/c017.test.ts")])).toEqual(ofClass("C017"));
  });

  it("of the reply probes is each arm of a class with a reply probe", () => {
    const replyClasses = ["C001", "C003", "C032", "C033", "C034", "C037", "C041", "C046"];
    expect(reached([src("probes/replies.test.ts")])).toEqual(ARMS.filter((arm) => replyClasses.includes(arm.class)).map((arm) => arm.id));
  });

  it("of a list of targets is each arm of a test file that imports the list", () => {
    // Only the test file of C001 imports the key targets. The check of the arms in `arms.test.ts` is the root of no arm.
    expect(reached([src("targets/key-targets.ts")])).toEqual(ofClass("C001"));
  });

  it("of Markdown, or of a file that no arm imports, is no arm", () => {
    expect(reached([`${RIG}/README.md`, "docs/ROADMAP.md", src("index.ts")])).toEqual([]);
    expect(reached(["packages/catalog/src/data/class-dimensions.json"])).toEqual(all);
  });

  it("of the file of the arms is each arm whose entry changes", () => {
    const changedBuild = ARMS.map((arm) => (arm.id === "msgpackr-243" ? { ...arm, build: `${arm.build} && true` } : arm));
    expect(reached([ARMS_FILE], ARMS, changedBuild)).toEqual(["msgpackr-243"]);
    expect(reached([ARMS_FILE], ARMS.filter((arm) => arm.id !== "js-bson-966"))).toEqual(["js-bson-966"]);
    // A new file of the arms has no entries before the change.
    expect([...armReach({ arms: ARMS, baseArms: undefined, changed: [ARMS_FILE], texts }).keys()]).toEqual(all);
    expect(reached([ARMS_FILE])).toEqual([]);
  });
});

describe("a change to shared code of the rig", () => {
  it("reaches each arm", () => {
    const shared = [src("outcome.ts"), src("arms.ts"), src("cuts.ts"), src("matrix.ts"), src("targets/target.ts"), src("probes/report.ts")];
    const config = [`${RIG}/package.json`, `${RIG}/vitest.config.ts`, "pnpm-lock.yaml", ".github/workflows/rig-arms.yml"];
    for (const path of [...shared, ...config]) expect(reached([path]), path).toEqual(all);
  });
});

/** The `package.json` of each folder of `packages`, with its path in the repository. */
const manifests = new Map(
  execFileSync("git", ["ls-files", "packages/*/package.json"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "")
    .map((path) => [path, readFileSync(`${root}${path}`, "utf8")] as const),
);

/** This function gives the ids of the arms that a change of `changed` reaches, with the manifests of the packages. */
const reachedOutside = (changed: readonly string[]): string[] => [...armReach({ arms: ARMS, baseArms: ARMS, changed, texts, manifests }).keys()];

describe("a change outside the rig", () => {
  it("of the files of the change of the pins of the targets is no arm", () => {
    // That change edited `renovate.json` and added a test file that no arm imports. The old rule started each arm.
    expect(reachedOutside(["renovate.json", src("target-pins.test.ts")])).toEqual([]);
  });

  it("of an input of the install, of the workflow or of a package of the rig is each arm", () => {
    const paths = [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      ".gitattributes",
      RIG_WORKFLOW,
      "packages/site/package.json",
      "packages/catalog/src/index.ts",
      "packages/suite-sockjs/src/index.ts",
      "packages/suite-graphql-http/package.json",
      ".github/actions/setup/action.yml",
      "a-new-file.json",
    ];
    for (const path of paths) expect(reachedOutside([path]), path).toEqual(all);
  });

  it("of a package that the rig does not use, of another workflow or of a path of the inert list is no arm", () => {
    const paths = [
      "packages/site/src/main.ts",
      "packages/suite-mqtt/src/index.ts",
      ".github/workflows/ci.yml",
      "renovate.json",
      "LICENSE",
      "docs/probe-map.json",
      "scripts/measures.ts",
      "repros/one/index.ts",
    ];
    for (const path of paths) expect(reachedOutside([path]), path).toEqual([]);
  });

  it("reaches each arm with no manifests", () => {
    expect(reached(["renovate.json"])).toEqual(all);
  });

  it("knows the packages that the rig uses", () => {
    expect([...workspaceFolders(manifests)].sort()).toEqual([
      "packages/catalog",
      RIG,
      // The SockJS suite uses the scripted server of the Engine.IO suite.
      "packages/suite-engineio",
      "packages/suite-graphql-http",
      "packages/suite-sockjs",
    ]);
  });

  it("counts a path of the inert list when the code or a string of a file names it", () => {
    const named = new Map([
      ["a.ts", 'const map = new URL("../../../docs/probe-map.json", import.meta.url);'],
      ["b.ts", "// The design is in docs/W26-RIG.md.\nexport const one = 1;"],
    ]);
    expect(namesPath(named, ["a.ts"], "docs/probe-baseline.json")).toBe(true);
    expect(namesPath(named, ["b.ts"], "docs/W26-RIG.md")).toBe(false);
    expect(reachesFromOutside("docs/probe-map.json", new Set([RIG]), true)).toBe(true);
    expect(reachesFromOutside(".github/workflows/ci.yml", new Set([RIG]), true)).toBe(true);
  });

  it("has a reason for each path of the inert list", () => {
    for (const [path, reason] of Object.entries(INERT_ROOT)) expect(reason.length, path).toBeGreaterThan(10);
  });
});

describe("the files that an arm job reads", () => {
  const workflow = readFileSync(`${root}${RIG_WORKFLOW}`, "utf8");
  // The arm job starts the test files of `src/probes`, each container test file and the fault proxy. It loads their imports.
  const starts = [...texts.keys()].filter(
    (path) => (path.startsWith(src("probes/")) && path.endsWith(".test.ts")) || path.endsWith(".container.test.ts") || path === src("container/start-proxy.ts"),
  );
  const loaded = new Set(starts);
  for (const path of loaded) for (const used of importsOf(path, texts.get(path) ?? "")) if (texts.has(used)) loaded.add(used);
  const packages = [...workspaceFolders(manifests)].filter((folder) => folder !== RIG);
  const code = new Map([
    ...[...texts].filter(([path]) => loaded.has(path)),
    ...execFileSync("git", ["ls-files", ...packages], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((path) => path.endsWith(".ts"))
      .map((path) => [path, readFileSync(`${root}${path}`, "utf8")] as const),
    ...["package.json", "vitest.config.ts", "tsconfig.json", "tsconfig.test.json"].map(
      (name) => [`${RIG}/${name}`, readFileSync(`${root}${RIG}/${name}`, "utf8")] as const,
    ),
  ]);

  it("are the test files of the probes and the container test files", () => {
    const tests = [...workflow.matchAll(/vitest run (\S+)/g)].map((match) => match[1]);
    expect(tests).toEqual(["src/probes", ".container.test.ts"]);
  });

  it("name no path of the inert list", () => {
    // A file of this list that names a path of the inert list needs the path out of the list.
    for (const entry of Object.keys(INERT_ROOT)) {
      const names = [...code.keys()].filter((path) => namesPath(code, [path], entry.endsWith("/") ? `${entry}x` : entry));
      expect(names, entry).toEqual([]);
    }
  });

  it("come from the workflow, with no local action and no root script", () => {
    expect(workflow).not.toMatch(/uses:\s*\.\//);
    const lines = workflow.split("\n").filter((line) => !line.trim().startsWith("#"));
    for (const entry of Object.keys(INERT_ROOT)) expect(lines.filter((line) => line.includes(entry)), entry).toEqual([]);
  });
});

/** This function gives the text of the data file `name` of the catalog, with its path in the repository. */
const dataFile = (name: string): [string, string] => [`${CATALOG_DATA}${name}`, readFileSync(`${root}${CATALOG_DATA}${name}`, "utf8")];

/** This function gives the ids of the arms that an edit of the entries of the data file `name` reaches. */
const reachedByEdit = (name: string, edit: (entries: Record<string, unknown>[]) => unknown[]): string[] => {
  const [path, text] = dataFile(name);
  const links = dataFile("finding-classes.json");
  const after = JSON.stringify(edit(JSON.parse(text) as Record<string, unknown>[]), undefined, 2);
  const catalog = { before: new Map([links, [path, text]]), after: new Map([links, [path, after]]) };
  return [...armReach({ arms: ARMS, baseArms: ARMS, changed: [path], texts, catalog }).keys()];
};

/** This function gives an edit that adds a note to the first entry that `pick` selects. */
const noteOn =
  (pick: (entry: Record<string, unknown>) => boolean) =>
  (entries: Record<string, unknown>[]): unknown[] => {
    const at = entries.findIndex(pick);
    return entries.map((entry, index) => (index === at ? { ...entry, note: "changed" } : entry));
  };

describe("a change to the data of the catalog", () => {
  it("of the entry of one class is the arms of that class", () => {
    expect(reachedByEdit("class-dimensions.json", noteOn((entry) => entry["class"] === "C017"))).toEqual(ofClass("C017"));
    expect(reachedByEdit("class-dimensions.json", noteOn((entry) => entry["class"] === "C001"))).toEqual(ofClass("C001"));
  });

  it("of the link of a finding is the arms of the classes of the link", () => {
    expect(reachedByEdit("finding-classes.json", noteOn((entry) => entry["class"] === "C001"))).toEqual(ofClass("C001"));
  });

  it("of a table that the code of no arm reads is no arm", () => {
    // Only the check of the probe map reads this table. It is the root of no arm.
    expect(reachedByEdit("class-formats.json", noteOn(() => true))).toEqual([]);
    // The code of the C017 arms reads only the dimensions, so a change of a finding of C017 reaches no arm.
    const links = JSON.parse(dataFile("finding-classes.json")[1]) as { finding: string; class: string }[];
    const ofC017 = links.find((link) => link.class === "C017")?.finding;
    expect(reachedByEdit("findings.json", noteOn((entry) => entry["id"] === ofC017))).toEqual([]);
  });

  it("of a table that a call with `catalog` can read is each arm of that call", () => {
    // The test files of C020 give `catalog` to the security gate, and the gate reads the findings and the packages.
    const links = JSON.parse(dataFile("finding-classes.json")[1]) as { finding: string; class: string }[];
    const ofC020 = links.find((link) => link.class === "C020")?.finding;
    expect(reachedByEdit("findings.json", noteOn((entry) => entry["id"] === ofC020))).toEqual(ofClass("C020"));
    const packages = reachedByEdit("packages.json", noteOn(() => true));
    expect(packages).toEqual(expect.arrayContaining([...ofClass("C020"), ...ofClass("C053")]));
    expect(packages).not.toEqual(expect.arrayContaining(ofClass("C001")));
  });

  it("of an entry with no class is each arm that reads the table", () => {
    // The code of each arm reads the dimensions of its class.
    expect(reachedByEdit("class-dimensions.json", (entries) => [...entries, { note: "no class" }])).toEqual(all);
  });

  it("of an entry of a finding is the arms of the classes of the finding", () => {
    const links = JSON.parse(dataFile("finding-classes.json")[1]) as { finding: string; class: string }[];
    const finding = links.find((link) => link.class === "C001")?.finding;
    const classes = new Set(links.filter((link) => link.finding === finding).map((link) => link.class));
    const [path, text] = dataFile("class-dimensions.json");
    const entries = JSON.parse(text) as Record<string, unknown>[];
    const after = JSON.stringify([...entries, { finding }]);
    const catalog = { before: new Map([dataFile("finding-classes.json"), [path, text]]), after: new Map([dataFile("finding-classes.json"), [path, after]]) };
    expect(changedClasses(path, catalog)).toEqual(classes);
  });

  it("of a new file, or of an order of the entries, is each arm or no arm", () => {
    const [path, text] = dataFile("class-dimensions.json");
    const links = dataFile("finding-classes.json");
    expect(changedClasses(path, { before: new Map([links]), after: new Map([links, [path, text]]) })).toBeUndefined();
    expect(reachedByEdit("class-dimensions.json", (entries) => [...entries].reverse())).toEqual([]);
  });

  it("names the table of a file and the tables that the code reads", () => {
    expect(tableOf(`${CATALOG_DATA}class-dimensions.json`)).toBe("classDimensions");
    expect(tableOf(FINDING_CLASSES)).toBe("findingClasses");
    const code = (text: string): Set<string> | undefined => catalogTables(new Map([["a.ts", text]]), ["a.ts"]);
    expect(code("const rows = catalog.probes.filter(Boolean);")).toEqual(new Set(["probes"]));
    expect(code("const { probes } = catalog;")).toBeUndefined();
    expect(code('import * as all from "@wirelab/catalog";')).toBeUndefined();
    expect(code('import { type Catalog, catalog } from "@wirelab/catalog";')).toEqual(new Set());
    // A use of `catalog` as a value, or a value of the type `Catalog`, can read any table.
    expect(code("use(catalog);")).toBeUndefined();
    expect(code("const copy = { ...catalog };")).toBeUndefined();
    expect(code("const count = (one: Catalog): number => one.packages.length;")).toBeUndefined();
    // A read by path, a subpath of the package and a JSON import into the data can read any table.
    expect(code('readFileSync("packages/catalog/src/data/findings.json", "utf8");')).toBeUndefined();
    expect(code('import { findings } from "@wirelab/catalog/findings";')).toBeUndefined();
    const at = (path: string, text: string): Set<string> | undefined => catalogTables(new Map([[path, text]]), [path]);
    expect(at(src("probes/c999.ts"), 'import data from "../../../catalog/src/data/findings.json" with { type: "json" };')).toBeUndefined();
    expect(at(src("arms.ts"), 'import data from "./arms.json" with { type: "json" };')).toEqual(new Set());
    // Comments and the text of strings and templates are not code.
    const text = ["// the catalog", '"the catalog"', "`${String(catalog.classes.length)} of the catalog`", "catalog?.probes"].join("\n");
    expect(code(text)).toEqual(new Set(["classes", "probes"]));
  });

  it("keeps only the code of a source file", () => {
    expect(codeOf('import { catalog } from "@wirelab/catalog";\nconst a = "x";')).toBe(' \nconst a = "";');
    expect(codeOf("const b = `a ${c ? { d: 1 }.d : 2} e`; // f")).toBe("const b = `` c ? { d: 1 }.d : 2``; ");
    expect(codeOf("/* g */ h('i\\'j');")).toBe('  h("");');
  });
});

describe("the check of the catalog reads of an arm", () => {
  // The code of the C017 arms reads only the dimensions. The test files of C020 give `catalog` to a call.
  const c017 = ARMS.find((arm) => arm.class === "C017") as Arm;
  const c020 = ARMS.find((arm) => arm.class === "C020") as Arm;
  const check = (arm: Arm, table: string, files: string[]) => readsOutsideScan(arm, ARMS, texts, [{ table, files }]);

  it("passes a read of a table that the scan gives", () => {
    const result = check(c017, "classDimensions", [src("probes/c017.ts"), src("probes/c017.test.ts")]);
    expect(result.scanned).toEqual(new Set(["classDimensions"]));
    expect(result.read).toEqual(new Set(["classDimensions"]));
    expect(result.outside).toEqual([]);
  });

  it("finds a read of the arm that the scan does not give", () => {
    const read = { table: "findings", files: [src("probes/c017.ts"), src("probes/c017.test.ts")] };
    expect(readsOutsideScan(c017, ARMS, texts, [read]).outside).toEqual([read]);
  });

  it("finds a read of a worker entry, because a worker starts it by its URL", () => {
    expect(check(c017, "findings", [src("workers/a-new-entry.ts")]).outside).toHaveLength(1);
    expect(check(c017, "findings", []).outside).toHaveLength(1);
  });

  it("does not count a read that a setup file of other tests started through a shared function", () => {
    // The stack of a sweep has no test file, because the setup file defines the tests.
    const files = [src("security-gate.ts"), src("check-telemetry.ts"), src("probes/sweep.test-setup.ts")];
    const arrow = ARMS.find((arm) => arm.id === "arrow-js-535") as Arm;
    const result = check(arrow, "classes", files);
    expect(result.scanned?.has("classes")).toBe(false);
    expect(result.outside).toEqual([]);
    expect(result.others).toBe(1);
  });

  it("does not count a read of another test file of the run", () => {
    const result = check(c017, "findings", [src("probes/c005.test.ts")]);
    expect(result.outside).toEqual([]);
    expect(result.others).toBe(1);
    expect(result.read).toEqual(new Set());
  });

  // Each probe that writes a report loads the telemetry of the checks, so the file is in the closure of each such arm. The
  // gate of the public runs is not in the closure of the C001 arms, but the test files of other classes start it.
  describe("with a shared file that calls the reader", () => {
    const arrow = ARMS.find((arm) => arm.id === "arrow-js-535") as Arm;
    const own = src(`probes/${arrow.class.toLowerCase()}.test.ts`);
    const gate = [src("security-gate.ts"), src("check-telemetry.ts")];

    it.each(["classes", "findingClasses", "findings", "upstream"])("does not count a read of %s that another test file starts", (table) => {
      const result = check(arrow, table, [...gate, src("probes/c028.test.ts")]);
      expect(result.scanned?.has(table)).toBe(false);
      expect(result.outside).toEqual([]);
      expect(result.others).toBe(1);
      expect(result.read).toEqual(new Set());
    });

    it("finds the same read when the test file of the arm starts it, or when the stack has no test file", () => {
      expect(check(arrow, "classes", [...gate, own]).outside).toHaveLength(1);
      expect(check(arrow, "classes", gate).outside).toHaveLength(1);
    });

    it("finds a read by a file of the arm, also when another test file starts it", () => {
      expect(check(arrow, "classes", [src("check-telemetry.ts"), src("probes/c028.test.ts")]).outside).toHaveLength(1);
    });
  });

  it("passes each read of an arm whose closure can read any table", () => {
    const result = check(c020, "findings", [src("probes/c020.test.ts")]);
    expect(result.scanned).toBeUndefined();
    expect(result.outside).toEqual([]);
  });
});

describe("a plan that reaches no arm", () => {
  it("passes the gate with no arm job", () => {
    // A change to Markdown reaches no arm, so the plan can give an empty matrix.
    expect(reached([`${RIG}/README.md`])).toEqual([]);
    const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");
    // The job arms then skips. The gate allows that skip, and a failure of the plan job still fails the gate.
    expect(workflow).toMatch(/\n {4}if: needs\.plan\.outputs\.matrix != '\[\]'\n/);
    expect(workflow).toMatch(/\n {4}needs: \[changes, plan, arms, reads\]\n/);
    expect(workflow).toMatch(/\n {10}allow-skip: arms reads\n/);
  });
});

describe("the job of the catalog reads", () => {
  const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");
  /** This function gives the text of the job `id` of the workflow. */
  const job = (id: string): string => {
    const start = workflow.indexOf(`\n  ${id}:\n`);
    const end = workflow.slice(start + 1).search(/\n {2}[\w-]+:\n/);
    return workflow.slice(start, end < 0 ? undefined : start + 1 + end);
  };

  it("checks the reads after the arms, and checks out no code of another repository", () => {
    // A step that starts code of this repository after a checkout of another repository is a poisonable step of CodeQL.
    const reads = job("reads");
    expect(reads).toMatch(/\n {4}needs: \[arms\]\n/);
    expect(reads).toContain("node packages/rig/src/arm-reads.ts");
    expect(reads).not.toContain("repository:");
    expect(job("arms")).not.toContain("arm-reads.ts");
  });

  it("has the record of each arm in the folder of its id, in the report of the arm", () => {
    const arms = job("arms");
    expect(arms.split("WIRELAB_CATALOG_READS: ${{ runner.temp }}/catalog-reads/${{ matrix.id }}\n")).toHaveLength(3);
    expect(arms).toContain("            ${{ runner.temp }}/catalog-reads\n");
  });
});

describe("a change of the lockfile", () => {
  /** This function gives the ids of the arms that a change of `changed` reaches, with the manifests and a lock verdict. */
  const reachedWith = (changed: readonly string[], lock: { changed: boolean } | undefined): string[] => [
    ...armReach({ arms: ARMS, baseArms: ARMS, changed, texts, manifests, ...(lock === undefined ? {} : { lock }) }).keys(),
  ];
  const all = ARMS.map((arm) => arm.id);

  it("reaches no arm when it does not alter the closure of the rig", () => {
    expect(reachedWith([LOCKFILE], { changed: false })).toEqual([]);
    // The workflow file still reaches each arm, so the smoke run of a template sync stays.
    expect(reachedWith([LOCKFILE, RIG_WORKFLOW], { changed: false })).toEqual(all);
  });

  it("reaches each arm when it alters the closure, or when the plan has no verdict", () => {
    expect(reachedWith([LOCKFILE], { changed: true })).toEqual(all);
    expect(reachedWith([LOCKFILE], undefined)).toEqual(all);
  });

  it("gets the verdict and the lines of the reader", () => {
    const calls: unknown[] = [];
    const change = (packages: number) => ({ settings: [], importers: [], packages: Array.from({ length: packages }, (_, i) => ({ purl: `pkg:npm/p${String(i)}@1.0.0`, kind: "added" })) });
    const reader = (packages: number): LockReader => ({
      parsePnpmLock: (text) => text,
      closureChange: (before, after, roots) => {
        calls.push([before, after, roots]);
        return change(packages);
      },
      closureChanged: (one) => one.packages.length > 0,
    });
    expect(lockVerdict(reader(0), "a", "b")).toEqual({ changed: false, lines: [`The change of ${LOCKFILE} does not alter the closure of ${RIG}.`] });
    expect(calls).toEqual([["a", "b", [RIG]]]);
    const many = lockVerdict(reader(23), "a", "b");
    expect(many.changed).toBe(true);
    expect(many.lines).toHaveLength(22);
    expect(many.lines[1]).toBe("  added pkg:npm/p0@1.0.0");
    expect(many.lines.at(-1)).toBe("  and 3 more packages");
  });

  it("gets its reader in the plan job of the workflow, with a pinned version", () => {
    const workflow = readFileSync(`${root}${RIG_WORKFLOW}`, "utf8");
    expect(workflow).toMatch(/--ignore-scripts @mark1russell7\/package-id@\d+\.\d+\.\d+;/);
    expect(workflow).toMatch(/\n {10}LOCK_READER: \$\{\{ steps\.lock\.outputs\.reader \}\}\n/);
  });
});

describe("a draft pull request", () => {
  const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");

  it("starts no arm, and the event ready_for_review starts the arms on the head", () => {
    expect(workflow).toMatch(/\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]\n/);
    // The job changes skips on a draft, so the plan and the arms skip after it.
    expect(workflow).toMatch(/\n {4}name: Changes\n(?: {4}#.*\n)* {4}if: \$\{\{ github\.event\.pull_request\.draft != true \}\}\n/);
  });

  it("fails the check of the gate on a draft, because GitHub counts a skipped check as a pass", () => {
    const gate = workflow.slice(workflow.indexOf("\n  rig-arms-ok:\n"));
    expect(gate).toMatch(/\n {4}if: \$\{\{ !cancelled\(\) \}\}\n/);
    const refuse = gate.indexOf("- name: Refuse a draft");
    expect(refuse).toBeGreaterThan(0);
    expect(refuse).toBeLessThan(gate.indexOf("/.github/actions/gate-summary@"));
    expect(gate.slice(refuse)).toMatch(/^- name: Refuse a draft\n {8}if: \$\{\{ github\.event\.pull_request\.draft == true \}\}\n {8}run: \|\n(?: {10}.*\n)* {10}exit 1\n/);
  });
});

describe("a change to a file with only types", () => {
  const target = src("targets/target.ts");
  const text = texts.get(target) ?? "";
  const withBase = (before: string): string[] => [
    ...armReach({ arms: ARMS, baseArms: ARMS, changed: [target], texts, baseTexts: new Map([[target, before]]) }).keys(),
  ];

  it("reaches no arm when the file has only types before and after the change", () => {
    expect(typesOnly(text)).toBe(true);
    expect(withBase(text)).toEqual([]);
    // A new file has no text before the change.
    expect([...armReach({ arms: ARMS, baseArms: ARMS, changed: [target], texts, baseTexts: new Map() }).keys()]).toEqual([]);
  });

  it("reaches each arm of the file when the file had code before the change", () => {
    expect(withBase(`${text}\nexport const removed = 1;\n`)).toEqual(all);
  });

  it("knows the type statements", () => {
    const types = [
      'import type { A } from "./a.ts";\nexport type B = A |\n  "x";\n',
      "export interface C {\n  readonly d: (e: string) => void;\n}\ninterface D extends C {}\nexport type E =\n  | 1\n  | 2;\n",
      '/** A comment. */\nexport type { A } from "./a.ts";\nexport type * from "./b.ts";\ntype F<T> = T extends string\n  ? 1\n  : 2;\n',
    ];
    for (const one of types) expect(typesOnly(one), one).toBe(true);
  });

  it("finds the code in a file", () => {
    const code = [
      "",
      "// Only a comment.\n",
      "export const a = 1;\n",
      "export type A = 1;\nfoo();\n",
      "export type A = 1\nfoo();\n",
      "export type A = 1; ;foo();\n",
      "export interface A {} foo();\n",
      'import type from "./a.ts";\n',
      'import "./a.ts";\n',
      "type = 1;\n",
      "export type A = `x${string}`;\n",
      "export enum A { B }\n",
      "export type A = { b: 1 };\n}\n",
      "export type A = 'b\n';\n",
    ];
    for (const one of code) expect(typesOnly(one), one).toBe(false);
  });
});

describe("the closure of each arm", () => {
  const homes = targetHomes(texts, ARMS);

  it("has the home of each target and the probe module of the class", () => {
    // One call has all the paths, because each call makes the import graph and the closure of each arm.
    const reach = armReach({ arms: ARMS, baseArms: ARMS, changed: [...texts.keys()], texts });
    for (const arm of ARMS) {
      const probe = src(`probes/${arm.class.toLowerCase()}.ts`);
      const own = arm.targets.flatMap((id) => homes.get(id) ?? []);
      for (const path of existsSync(`${root}${probe}`) ? [probe, ...own] : own) expect(reach.get(arm.id), `${arm.id} ${path}`).toContain(path);
    }
  });

  it("does not take a module specifier for the id of a target", () => {
    const arm = { ...ARMS[0], targets: ["client/ws"] } as Arm;
    const files = new Map([
      [`${RIG}/src/targets/home.ts`, `import WebSocket from "client/ws";\nexport const target = { id: "client/ws" };\n`],
      [`${RIG}/src/targets/other.ts`, `import WebSocket from "client/ws";\nimport "client/ws";\nconst m = import("client/ws");\n`],
    ]);
    expect(targetHomes(files, [arm])).toEqual(new Map([["client/ws", [`${RIG}/src/targets/home.ts`]]]));
  });

  it("leaves out the files of other targets only when each target has one home", () => {
    expect([...homes].filter(([, paths]) => paths.length > 1)).toEqual([]);
    // The ids of the sockjs-client targets come from the transports of the suite, so the arm has no cut.
    // `sweepTarget` makes the ids of the sweeps from a package and a topic, so these arms have no cut. Each such arm
    // starts for more changes than it needs, and it does not miss a change.
    expect(ARMS.filter((arm) => !cutsTargets(arm, homes)).map((arm) => arm.id)).toEqual([
      "sockjs-client-c016",
      "engine-io-client-c043",
      "websocket-c043",
      "signalr-c003",
      "protobuf-ts-c003",
      "graphql-http-c003",
      "graphql-http-c041",
      "protobuf-ts-c039",
      "protobufjs-c025",
    ]);
  });

  it("agrees with the modules: each module that gives an arm target is its home or imports its home", async () => {
    const graph = new Map([...texts].map(([path, text]) => [path, importsOf(path, text)] as const));
    const imports = (from: string, to: string): boolean => {
      const seen = new Set<string>();
      const next = [from];
      for (let path = next.pop(); path !== undefined; path = next.pop()) {
        if (path === to) return true;
        if (!seen.has(path)) next.push(...(graph.get(path) ?? []));
        seen.add(path);
      }
      return false;
    };
    const ids = (value: unknown): string[] => {
      if (Array.isArray(value)) return value.flatMap(ids);
      const id = (value as { readonly id?: unknown } | null)?.id;
      return typeof value === "object" && typeof id === "string" ? [id] : [];
    };
    const problems: string[] = [];
    // A test file gives no arm target, and its import in a test starts its suites in the wrong place.
    const modules = [...texts.keys()].filter((one) => one.startsWith(src("targets/")) && !one.endsWith(".test.ts"));
    for (const path of modules) {
      const module = (await import(`${root}${path}`)) as Record<string, unknown>;
      for (const id of new Set(Object.values(module).flatMap(ids))) {
        const home = homes.get(id);
        if (home === undefined || home.length === 0) continue;
        if (!home.some((one) => imports(path, one))) problems.push(`${path} gives ${id}, and its home is ${home.join(", ")}.`);
      }
    }
    expect(problems).toEqual([]);
    // The test imports each target module and its client package, so the time limit grows with the number of modules.
  }, 10_000 + 3_000 * [...texts.keys()].filter((one) => one.startsWith(src("targets/"))).length);
});

describe("the rows of the matrix", () => {
  it("give a base row and a fixed row for each arm", () => {
    const rows = armRows(ARMS);
    expect(rows).toHaveLength(ARMS.length * 2);
    const hls = ARMS.find((arm) => arm.id === "hls-js-c001");
    expect(rows.filter((row) => row.id === "hls-js-c001")).toEqual([
      expect.objectContaining({ kind: "base", commit: hls?.base, patch: "" }),
      expect.objectContaining({ kind: "fixed", commit: hls?.base, patch: hls?.patch }),
    ]);
    const stomp = ARMS.find((arm) => arm.id === "stompjs-763");
    expect(rows.find((row) => row.id === "stompjs-763" && row.kind === "fixed")).toEqual(expect.objectContaining({ commit: stomp?.fix, patch: "", copy: "esm6 bundles", sparse: "" }));
    expect(rows.find((row) => row.id === "signalr-c016")).toEqual(expect.objectContaining({ sparse: "src/SignalR/clients/ts" }));
    const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");
    expect(workflow).toMatch(/\n {10}sparse-checkout: \$\{\{ matrix\.sparse \}\}\n/);
  });

  it("keep the two rows of one arm with the rung container for the smoke run", () => {
    const rows = armRows(ARMS);
    const first = ARMS.find((arm) => arm.rungs?.includes("container") === true)?.id;
    expect(smokeRows(rows).map((row) => `${row.id} ${row.kind}`)).toEqual([`${String(first)} base`, `${String(first)} fixed`]);
    const plain = rows.filter((row) => row.container !== "true");
    expect(smokeRows(plain).map((row) => row.id)).toEqual([plain[0]?.id, plain[0]?.id]);
    expect(smokeRows([])).toEqual([]);
  });
});

describe("the arm jobs of a change", () => {
  /** This function gives the plan of a change of `changed`. */
  const plan = (...changed: string[]): ReturnType<typeof planOf> =>
    planOf(ARMS, armReach({ arms: ARMS, baseArms: ARMS, changed, texts, manifests }), manifests);

  it("of the docs, or of the code of a package that the rig does not use, are none", () => {
    expect(plan("docs/ROADMAP.md", "notes/a.patch", `${RIG}/README.md`)).toEqual({ rows: [], smoke: false });
    expect(plan("packages/suite-mqtt/src/index.ts", ".github/workflows/suite-mqtt.yml")).toEqual({ rows: [], smoke: false });
  });

  it("of the target of one library are the two jobs of each arm of its targets", () => {
    const { rows, smoke } = plan(src("targets/stompjs-session.ts"));
    expect(smoke).toBe(false);
    expect(rows.map((row) => `${row.id} ${row.kind}`)).toEqual(["sockjs-client-c016 base", "sockjs-client-c016 fixed", "stompjs-c016 base", "stompjs-c016 fixed"]);
    expect(plan(`${RIG}/arms/hls-js-c001.patch`).rows.map((row) => row.id)).toEqual(["hls-js-c001", "hls-js-c001"]);
  });

  it("of the shared code or of the pins of the rig are the two jobs of each arm", () => {
    for (const path of [src("outcome.ts"), src("targets/target.ts"), `${RIG}/package.json`, "packages/catalog/src/index.ts", "packages/catalog/package.json", "a-new-file.json"]) {
      expect(plan(path), path).toEqual({ rows: armRows(ARMS), smoke: false });
      // An input of the install next to such a path does not make the plan smaller.
      expect(plan(LOCKFILE, "package.json", path), path).toEqual({ rows: armRows(ARMS), smoke: false });
    }
  });

  it("of only inputs of the install are the smoke run", () => {
    // These are the files of updates of a tool, of a client of a suite, of an override and of the workflow.
    const updates = [["package.json", LOCKFILE], ["packages/suite-mqtt/package.json", LOCKFILE], ["pnpm-workspace.yaml", LOCKFILE], [RIG_WORKFLOW], [LOCKFILE], [".npmrc"]];
    for (const paths of updates) expect(plan(...paths), paths.join(" ")).toEqual({ rows: smokeRows(armRows(ARMS)), smoke: true });
    const workspace = workspaceFolders(manifests);
    expect([`${RIG}/package.json`, "packages/suite-sockjs/package.json", "packages/suite-mqtt/src/index.ts"].filter((path) => installOnly(path, workspace))).toEqual([]);
  });

  it("read each source file a fixed number of times for each count of catalog files", () => {
    // A scan of the closure of each arm for each catalog file made the plan slow, so the count must not grow.
    const readsOf = (files: number): number => {
      let reads = 0;
      class CountedTexts extends Map<string, string> {
        override get(path: string): string | undefined {
          reads += 1;
          return super.get(path);
        }
      }
      const paths = [...Array(files).keys()].map((index) => `${CATALOG_DATA}table-${String(index)}.json`);
      armReach({ arms: ARMS, baseArms: ARMS, changed: paths, texts: new CountedTexts(texts), catalog: { before: new Map(), after: new Map() } });
      return reads;
    };
    expect(readsOf(1)).toBeGreaterThan(0);
    expect(readsOf(4)).toBe(readsOf(1));
    expect(readsOf(1)).toBeLessThanOrEqual(2 * texts.size);
  });

  it("come from the plan of the workflow, and a smoke run keeps no stamp of a pass", () => {
    const workflow = readFileSync(`${root}${RIG_WORKFLOW}`, "utf8");
    expect(workflow).toContain('\n          node packages/rig/src/arm-plan.ts "$base" >> "$GITHUB_OUTPUT"\n');
    expect(workflow).toContain("\n      smoke: ${{ steps.arms.outputs.smoke }}\n");
    expect(workflow).toContain("- if: needs.changes.outputs.match == 'true' && needs.plan.outputs.smoke == 'false' && needs.changes.outputs.stamp != ''\n");
    // A dispatch compares with the empty tree, so each arm starts.
    const output = execFileSync(process.execPath, [`${RIG}/src/arm-plan.ts`, "4b825dc642cb6eb9a060e54bf8d69288fbee4904"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    expect(output).toBe(`matrix=${JSON.stringify(armRows(ARMS))}\nsmoke=false\n`);
  });
});

/**
 * This function tells if the patterns keep `path`, with the meaning of `patterns.jq` of the action `changes` of the
 * template: the last pattern that matches the path decides.
 */
const keeps = (patterns: readonly string[], path: string): boolean => {
  const regex = (glob: string): RegExp =>
    new RegExp(
      `^${glob
        .replace(/[.+^$(){}|[\]\\]/g, "\\$&")
        .replace(/\*\*\//g, "\u0001")
        .replace(/\*\*/g, "\u0002")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, "[^/]")
        .replace(/\u0001/g, "(.*/)?")
        .replace(/\u0002/g, ".*")}$`,
    );
  let kept = false;
  for (const pattern of patterns) {
    const out = pattern.startsWith("!");
    if (regex(out ? pattern.slice(1) : pattern).test(path)) kept = !out;
  }
  return kept;
};

describe("the paths that start the plan", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "");
  const patterns = startPaths(stampPaths({ arms: ARMS, texts, manifests, files }));

  it("are each path that reaches an arm, other than the two files of the step smoke", () => {
    const changed = [...files, "a-new-file.json", ".npmrc", "packages/new/package.json"];
    const reaching = new Set([...armReach({ arms: ARMS, baseArms: undefined, changed, texts, manifests }).values()].flat());
    const smoke = [LOCKFILE, RIG_WORKFLOW];
    // These paths started no arm before: the filter had only the rig and the data of the catalog.
    for (const path of ["package.json", "packages/catalog/src/index.ts", "packages/suite-sockjs/src/index.ts", "packages/suite-graphql-http/src/index.ts"]) {
      expect(reaching.has(path), path).toBe(true);
    }
    expect([...reaching].filter((path) => !keeps(patterns, path)).sort()).toEqual([...smoke].sort());
  });

  it("are not the prose, the other workflows and the code of the packages that the rig does not use", () => {
    const paths = ["docs/ROADMAP.md", `${RIG}/README.md`, "renovate.json", ".github/workflows/ci.yml", "packages/site/src/main.ts"];
    expect(paths.filter((path) => keeps(patterns, path))).toEqual([]);
  });

  it("come from the step inputs, before the step changes, and a fault of that step starts the arms", () => {
    const workflow = readFileSync(`${root}${RIG_WORKFLOW}`, "utf8");
    expect(workflow).toContain("\n          paths: ${{ steps.inputs.outputs.start || '**' }}\n");
    expect(workflow.indexOf("- id: inputs\n")).toBeLessThan(workflow.indexOf("- id: changes\n"));
    const output = execFileSync(process.execPath, [`${RIG}/src/arm-stamp.ts`, "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const start = /\nstart<<RIG_START_PATHS\n([^]*)\nRIG_START_PATHS\n$/.exec(output)?.[1]?.split("\n") ?? [];
    expect(start.slice(-2)).toEqual([`!${LOCKFILE}`, `!${RIG_WORKFLOW}`]);
    expect(start[0]).toBe("**");
  });
});

describe("the stamp of a pass", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "");
  const patterns = stampPaths({ arms: ARMS, texts, manifests, files });
  const workflow = readFileSync(`${root}${RIG_WORKFLOW}`, "utf8");

  it("keeps each path that reaches an arm", () => {
    const outside = ["a-new-file.json", ".npmrc", ".github/actions/setup/action.yml", "packages/new/src/index.ts", "patches/ws.patch"];
    const changed = [...files, ...outside];
    const reaching = new Set([...armReach({ arms: ARMS, baseArms: undefined, changed, texts, manifests }).values()].flat());
    expect(reaching.size).toBeGreaterThan(100);
    for (const path of reaching) expect(keeps(patterns, path), path).toBe(true);
    // The stamp keeps each path of the rig other than Markdown, also a file that no arm imports.
    for (const path of files.filter((one) => one.startsWith(`${RIG}/`) && !one.endsWith(".md"))) expect(keeps(patterns, path), path).toBe(true);
  });

  it("leaves out Markdown, the inert list, other workflows and the packages that the rig does not use", () => {
    const paths = ["docs/ROADMAP.md", `${RIG}/README.md`, "docs/probe-map.json", "renovate.json", ".github/workflows/ci.yml", "packages/site/src/main.ts"];
    for (const path of paths) expect(keeps(patterns, path), path).toBe(false);
    expect(keeps(patterns, "packages/site/package.json")).toBe(true);
    expect(keeps(patterns, RIG_WORKFLOW)).toBe(true);
  });

  it("keeps a path of the inert list that the code of an arm names", () => {
    const probe = src(`probes/${String(ARMS[0]?.class.toLowerCase())}.ts`);
    const line = 'export const map = new URL("../../../../docs/probe-map.json", import.meta.url);';
    const more = stampPaths({ arms: ARMS, texts: new Map(texts).set(probe, `${texts.get(probe) ?? ""}\n${line}\n`), manifests, files });
    expect(patterns).toContain("!docs/**");
    expect(more).not.toContain("!docs/**");
    expect(keeps(more, "docs/probe-map.json")).toBe(true);
  });

  it("keeps a whole folder when a named path is not an exact pattern", () => {
    expect(stampPaths({ arms: [], texts: new Map(), manifests, files: [".github/workflows/a*.yml"] })).toContain("!.github/workflows/**");
    const odd = new Map([[src("probes/c999.ts"), 'export const one = "x*.yml";']]);
    const arm = { ...ARMS[0], class: "C999", targets: [] } as Arm;
    expect(stampPaths({ arms: [arm], texts: odd, manifests, files: [".github/workflows/x*.yml"] })).not.toContain("!.github/workflows/**");
  });

  it("skips the plan on a pass, and keeps the stamp only after a pass of the plan", () => {
    expect(workflow).toContain('run: node packages/rig/src/arm-stamp.ts HEAD HEAD^1 >> "$GITHUB_OUTPUT"');
    for (const step of ["changes", "smoke"]) {
      const output = `${step === "changes" ? "match" : step}: \${{ steps.${step}.outputs.match == 'true' && steps.pass.outputs.hit != 'true' && 'true' || 'false' }}`;
      expect(workflow).toContain(`\n      ${output}\n`);
    }
    const gate = workflow.slice(workflow.indexOf("\n  rig-arms-ok:\n"));
    expect(gate.indexOf("mode: save")).toBeGreaterThan(gate.indexOf("/.github/actions/gate-summary@"));
  });
});
