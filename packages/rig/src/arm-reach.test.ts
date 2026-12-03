import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ARMS_FILE,
  CATALOG_DATA,
  FINDING_CLASSES,
  RIG,
  armReach,
  armRows,
  catalogTables,
  changedClasses,
  codeOf,
  cutsTargets,
  importsOf,
  smokeRows,
  tableOf,
  targetHomes,
  typesOnly,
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
    expect(reached([src("targets/stompjs.ts")])).toEqual(["stompjs-763"]);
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

  it("starts the plan for a change of the data", () => {
    const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");
    expect(workflow).toMatch(/\n {12}packages\/catalog\/src\/data\/\*\*\n/);
  });
});

describe("a plan that reaches no arm", () => {
  it("passes the gate with no arm job", () => {
    // A change to Markdown reaches no arm, so the plan can give an empty matrix.
    expect(reached([`${RIG}/README.md`])).toEqual([]);
    const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");
    // The job arms then skips. The gate allows that skip, and a failure of the plan job still fails the gate.
    expect(workflow).toMatch(/\n {4}if: needs\.plan\.outputs\.matrix != '\[\]'\n/);
    expect(workflow).toMatch(/\n {4}needs: \[changes, plan, arms\]\n/);
    expect(workflow).toMatch(/\n {10}allow-skip: arms\n/);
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
    for (const arm of ARMS) {
      const probe = src(`probes/${arm.class.toLowerCase()}.ts`);
      const own = arm.targets.flatMap((id) => homes.get(id) ?? []);
      for (const path of existsSync(`${root}${probe}`) ? [probe, ...own] : own) expect(reached([path]), `${arm.id} ${path}`).toContain(arm.id);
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
    expect(ARMS.filter((arm) => !cutsTargets(arm, homes)).map((arm) => arm.id)).toEqual(["sockjs-client-c016"]);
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
    const workflow = readFileSync(`${root}.github/workflows/rig-arms.yml`, "utf8");
    expect(workflow).toContain('node packages/rig/src/arm-plan.ts "$base" --smoke >> "$GITHUB_OUTPUT"');
  });
});
