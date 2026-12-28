import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { create } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { Metadata } from "@grpc/grpc-js";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { catalog } from "@wirelab/catalog";
import { Upload } from "tus-js-client";
import { describe, expect, it } from "vitest";
import { formatsOfPackage, sweepPairs, sweepRecord, sweepText, type SweepRecord, type SweepRun, type SweepTables } from "./class-sweep.ts";
import { OUTCOME_PINS } from "./probes/outcome-pins.ts";
import { SWEEP_KNOWN, SWEEP_WAITS } from "./probes/sweep-known.ts";
import { NO_CODEC_CLIENTS, NO_RECONNECT_CLIENTS, NO_RETRY_CLIENTS, reasonCovers, SWEEP_REASONS, TYPED_TEXT_CLIENTS, type SweepReason } from "./sweep-reasons.ts";
import { UNTYPED_CLIENTS } from "./targets/declaration-targets.ts";
import { replyTargets } from "./targets/reply-targets.ts";
import { rigPackageDir } from "./targets/strict-layouts.ts";

// The record docs/class-sweep.json has the state of each pair of a package and a class. This file makes the record
// again from the catalog, the targets of the probes and the outcome pins, and compares the two texts.
// To write the record, start this file with CLASS_SWEEP=update. Then commit the record with the change.
const recordUrl = new URL("../../../docs/class-sweep.json", import.meta.url);
const probesUrl = new URL("./probes/", import.meta.url);

/** A target as the sweep reads it. */
interface NamedTarget {
  readonly id: string;
  readonly package: string;
}

/** The package of the catalog that owns a package of a target. A target can bind a part of its client. */
const OWNER: Readonly<Record<string, string>> = { "@aws-amplify/api-graphql": "aws-amplify" };

/** The reports of C017 have the name of their package, and `container` has all of them. Each other report starts with the id of its class. */
const C017_REPORTS: ReadonlySet<string> = new Set(["apache-arrow", "aws-sdk-s3", "connect-web", "container", "grpc-js"]);

/** This function gives the class of the report `name`, or undefined for a report of no class. */
const classOfReport = (name: string): string | undefined =>
  C017_REPORTS.has(name) || C017_REPORTS.has(name.replace(/-(container|kind)$/, "")) ? "C017" : /^c\d{3}(?=$|-)/.exec(name)?.[0].toUpperCase();

/** This function tells if `value` is a target: a record with an id and a package. */
const isTarget = (value: unknown): value is NamedTarget =>
  typeof value === "object" && value !== null && typeof (value as NamedTarget).id === "string" && typeof (value as NamedTarget).package === "string";

/** An import of targets in a probe test, for example `import { drainTargets } from "../targets/drain-targets.ts"`. */
const TARGET_IMPORT = /import \{([^}]*)\} from "\.\.\/(targets\/[a-z0-9-]+\.ts)";/g;

/**
 * This function gives the targets of one export of a target module: a target, a list of targets, or a function that
 * makes the list for one of its key tables. The function gives the same clients for each table.
 */
const targetsOf = (value: unknown): readonly unknown[] =>
  [typeof value === "function" ? (value as (table: string) => unknown)("memory") : value].flat();

/** This function gives each target that the probe test `file` imports: each imported name with the end `Target` or `Targets`. */
async function targetsOfTest(file: string): Promise<NamedTarget[]> {
  const text = await readFile(new URL(file, probesUrl), "utf8");
  const found: NamedTarget[] = [];
  for (const [, names = "", module = ""] of text.matchAll(TARGET_IMPORT)) {
    const wanted = names.split(",").map((name) => name.trim()).filter((name) => /Targets?$/.test(name) && !name.startsWith("type "));
    if (wanted.length === 0) continue;
    const loaded = (await import(new URL(`./${module}`, import.meta.url).href)) as Readonly<Record<string, unknown>>;
    found.push(...wanted.flatMap((name) => targetsOf(loaded[name])).filter(isTarget));
  }
  return found;
}

/** This function gives the targets of the reply cases of a class: the reply target of each case of its probe module. */
async function replyTargetsOf(file: string): Promise<NamedTarget[]> {
  const probe = (await import(new URL(file, probesUrl).href)) as { readonly cases?: () => readonly { readonly target: string }[] };
  const ids = new Set(probe.cases?.().map((one) => one.target));
  return replyTargets.filter((one) => ids.has(one.id));
}

/** This function gives each pair that a probe of the rig examines, with the state of its pins. */
async function runsOfRig(): Promise<SweepRun[]> {
  const files = await readdir(probesUrl);
  const failed = new Set(OUTCOME_PINS.pins.map((pin) => `${classOfReport(pin.report) ?? ""} ${pin.line.split(" | ")[0] ?? ""}`));
  const runs: SweepRun[] = [];
  for (const { id } of catalog.classes) {
    const name = id.toLowerCase();
    const tests = [`${name}.test.ts`, `${name}.sweep.test.ts`].filter((file) => files.includes(file));
    const targets = [...(await Promise.all(tests.map(targetsOfTest))).flat(), ...(await replyTargetsOf(`${name}.ts`))];
    for (const target of targets) runs.push({ class: id, package: OWNER[target.package] ?? target.package, fails: failed.has(`${id} ${target.id}`) });
  }
  return runs;
}

/**
 * This function gives the names of the packages that the rig installs, also the names behind an alias of npm. A package
 * of a run is there too: a suite of the workspace or a different package can bring it.
 */
async function installedPackages(): Promise<Set<string>> {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { readonly dependencies: Readonly<Record<string, string>> };
  const names = Object.entries(manifest.dependencies).flatMap(([name, range]) => [name, /^npm:(.+)@/.exec(range)?.[1] ?? name]);
  return new Set([...names.map((name) => OWNER[name] ?? name), ...runs.map((run) => run.package)]);
}

const runs = await runsOfRig();

describe("the record of the sweep", () => {
  it("has the state of each pair of the catalog, the targets and the pins", async () => {
    const text = sweepText(sweepRecord(catalog, runs, await installedPackages()));
    if (process.env["CLASS_SWEEP"] === "update") await writeFile(recordUrl, text);
    expect(await readFile(recordUrl, "utf8")).toBe(text);
  });

  it("has a target for each class with a written or proven probe, and each pinned fail is a fail of the record", async () => {
    const record = JSON.parse(await readFile(recordUrl, "utf8")) as SweepRecord;
    const examined = new Set(sweepPairs(record).filter((pair) => pair.state === "fails" || pair.state === "passes").map((pair) => pair.class));
    expect(catalog.probes.filter((probe) => probe.state !== "planned" && !examined.has(probe.class)).map((probe) => probe.class)).toEqual([]);
    const failing = new Set(sweepPairs(record, { state: "fails" }).map((pair) => pair.class));
    const pinned = new Set(OUTCOME_PINS.pins.flatMap((pin) => classOfReport(pin.report) ?? `no class: ${pin.report}`));
    expect([...pinned].filter((id) => !failing.has(id))).toEqual([]);
  });
});

describe("the known fails of the sweeps", () => {
  it("name a finding, or a row of the roadmap that is not done and has a class", async () => {
    const roadmap = (await readFile(new URL("../../../docs/ROADMAP.md", import.meta.url), "utf8")).split("\n");
    for (const [row, classId] of Object.entries(SWEEP_WAITS)) {
      const line = roadmap.find((one) => one.startsWith(`| ${row} |`)) ?? "";
      expect(line, row).toContain(classId);
      expect(line, row).toContain("| later |");
    }
    const names = new Set(Object.values(SWEEP_KNOWN).flatMap((lines) => Object.values(lines)));
    expect([...names].filter((name) => !/^F\d{4}$/.test(name) && SWEEP_WAITS[name] === undefined)).toEqual([]);
  });
});

describe("the reasons of the sweep", () => {
  /** The pairs of the record that have the state of a reason, with the facts that a reason reads. */
  const reasoned = async (): Promise<{ package: string; class: string; state: string; installed: boolean; protocols: string[] }[]> => {
    const record = JSON.parse(await readFile(recordUrl, "utf8")) as SweepRecord;
    return [...sweepPairs(record, { state: "excluded" }), ...sweepPairs(record, { state: "waits" })].map((pair) => ({
      ...pair,
      protocols: catalog.packageProtocols.filter((row) => row.package === pair.package).map((row) => row.protocol),
    }));
  };

  it("leave no open pair, so a new package or a new class needs a result or a reason for each pair", async () => {
    const record = JSON.parse(await readFile(recordUrl, "utf8")) as SweepRecord;
    expect(sweepPairs(record, { state: "open" }).map((pair) => `${pair.class} ${pair.package}`)).toEqual([]);
    expect(record.counts.open).toBe(0);
  });

  it("each cover a pair for each of their classes, packages and protocols, so an old reason goes away", async () => {
    const pairs = await reasoned();
    const unused = SWEEP_REASONS.flatMap((reason) => {
      const covered = pairs.filter((pair) => pair.state === reason.state && reasonCovers(reason, pair));
      return [
        ...(covered.length === 0 ? [reason.why] : []),
        ...(reason.classes ?? []).filter((id) => !covered.some((pair) => pair.class === id)),
        ...(reason.packages ?? []).filter((name) => !covered.some((pair) => pair.package === name)),
        ...(reason.protocols ?? []).filter((name) => !covered.some((pair) => pair.protocols.includes(name))),
      ];
    });
    expect(unused).toEqual([]);
  });

  it("exclude C054 for exactly the clients that publish no types", () => {
    expect(SWEEP_REASONS.find((one) => one.state === "excluded" && one.classes?.includes("C054") === true)?.packages).toEqual(UNTYPED_CLIENTS);
  });

  /** Words of the published code that have a different meaning, and the files that can have them. Each entry has its reason. */
  const OTHER_WORDS: Readonly<Record<string, { readonly files: RegExp; readonly words: RegExp }>> = {
    // The class EventSource is a server. It tells a browser the wait before the next connection.
    "faye-websocket": { files: /^lib\/faye\/eventsource\.js$/, words: /\b(?:_retry|DEFAULT_RETRY|retry)\b/g },
    // The package has a runner of extensions, and it exports none that sends a request again.
    "graphql-request": { files: /^build\/lib\/anyware\//, words: /\b(?:createRetryingExtension|retryingExtension|retrying|extensionRetry|retry)\b/g },
    // The text of the error of a signer, which stays with its provider.
    ethers: { files: /./, words: /cannot reconnect JsonRpcSigner/g },
  };

  /** This function removes the comments of `text`. A string on one line stays, so the text `"*\/*"` does not start a comment. */
  const code = (text: string): string => text.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`)|\/\*[\s\S]*?\*\/|(?<=^|[^:\\])\/\/.*$/gm, (_all, string: string | undefined) => string ?? "");

  it("reads the code out of the comments, and a string with the mark of a comment stays", () => {
    expect(code('a("*/*"); retry(); /* gone */ b("https://x"); // gone\nc(); /* gone\ngone */ d();')).toBe('a("*/*"); retry();  b("https://x"); \nc();  d();');
  });

  /** This function gives the files of the published code of a package that have a word of `words` out of a comment. */
  const filesWith = async (name: string, words: RegExp): Promise<string[]> => {
    const dir = rigPackageDir(name);
    const files = (await readdir(dir, { recursive: true })).filter((file) => /\.[cm]?js$/.test(file) && !/node_modules|\.min\./.test(file));
    expect(files.length, name).toBeGreaterThan(0);
    const texts = await Promise.all(files.map(async (file) => ({ file, text: await readFile(join(dir, file), "utf8") })));
    const other = OTHER_WORDS[name];
    const read = (one: { readonly file: string; readonly text: string }): string => (other?.files.test(one.file) === true ? code(one.text).replace(other.words, "") : code(one.text));
    return texts.filter((one) => words.test(read(one))).map((one) => one.file);
  };

  it("exclude the retry classes only for clients with no word of a retry in their code", async () => {
    for (const name of NO_RETRY_CLIENTS) expect(await filesWith(name, /retr(?:y|ies)|backoff|reconnect/i), name).toEqual([]);
    expect((await filesWith("graphql-ws", /retr(?:y|ies)|backoff|reconnect/i)).length, "the check finds a retry").toBeGreaterThan(0);
  });

  it("exclude the replay of operations only for clients with no word of a reconnect in their code", async () => {
    for (const name of NO_RECONNECT_CLIENTS) expect(await filesWith(name, /reconnect|resubscri/i), name).toEqual([]);
  });

  it("exclude the contract of a codec only for clients that export no codec", async () => {
    const codecs = async (name: string): Promise<string[]> =>
      Object.keys((await import(name)) as object).filter((one) => /encod|decod|codec|serializ|pars/i.test(one) && !/\$$|Type$|Error$/.test(one));
    // The parser of `hls.js` reads the text of a playlist, so it has no offset of bytes.
    for (const name of NO_CODEC_CLIENTS) expect((await codecs(name)).filter((one) => one !== "M3U8Parser"), name).toEqual([]);
    expect(await codecs("@msgpack/msgpack"), "the check finds a codec").toContain("encode");
  });

  it("exclude the structured values only for clients whose types refuse them", async () => {
    const value = { a: 1 };
    const refused: Readonly<Record<string, unknown>> = {
      // @ts-expect-error The key of an object is a string.
      "@aws-sdk/client-s3": () => new GetObjectCommand({ Bucket: "a", Key: value }),
      "@connectrpc/connect-node": [
        // @ts-expect-error The generated type of a text field is a string.
        () => create(StringValueSchema, { value }),
        // @ts-expect-error The option headers takes the input of the class Headers, whose values are strings.
        () => new Headers({ a: value }),
      ],
      "@connectrpc/connect-web": [
        // @ts-expect-error The generated type of a text field is a string.
        () => create(StringValueSchema, { value }),
        // @ts-expect-error The option headers takes the input of the class Headers, whose values are strings.
        () => new Headers({ a: value }),
      ],
      // @ts-expect-error A value of the metadata is a string or a buffer.
      "@grpc/grpc-js": () => new Metadata().set("a", value),
      // @ts-expect-error A value of the metadata is a string.
      "@protobuf-ts/grpcweb-transport": () => new GrpcWebFetchTransport({ baseUrl: "a", meta: { a: value } }),
      // @ts-expect-error A value of the metadata is a string.
      "tus-js-client": () => new Upload(Buffer.from("a"), { metadata: { a: value } }),
    };
    // The rig has no types of the DOM, so the test reads the type of the option headers of Connect in its declarations.
    const options = await readFile(join(rigPackageDir("@connectrpc/connect"), "dist/esm/call-options.d.ts"), "utf8");
    expect(options).toMatch(/headers\?: HeadersInit;/);
    // The type check refuses each line. The test holds that each client of the reason has one.
    expect(Object.keys(refused)).toEqual(TYPED_TEXT_CLIENTS);
  });

  it("cover a pair by class, package, each protocol and install", () => {
    const pair = { package: "a", class: "C001", protocols: ["p", "q"], installed: true };
    const covers = (fields: Partial<SweepReason>): boolean => reasonCovers({ state: "waits", why: "W.", ...fields }, pair);
    expect(covers({})).toBe(true);
    expect([covers({ classes: ["C001"] }), covers({ classes: ["C002"] })]).toEqual([true, false]);
    expect([covers({ packages: ["a"] }), covers({ packages: ["b"] })]).toEqual([true, false]);
    expect([covers({ protocols: ["p", "q"] }), covers({ protocols: ["p"] })]).toEqual([true, false]);
    expect(covers({ installed: false })).toBe(false);
    expect(reasonCovers({ state: "waits", why: "W.", protocols: ["p"] }, { ...pair, protocols: [] })).toBe(false);
  });
});

describe("sweepRecord", () => {
  const tables: SweepTables = {
    packages: [
      { name: "a", family: "f" },
      { name: "b", family: "f" },
    ] as SweepTables["packages"],
    packageProtocols: [
      { package: "a", protocol: "p" },
      { package: "b", protocol: "q" },
    ],
    protocolFormats: [
      { protocol: "p", format: "x" },
      { protocol: "q", format: "y" },
    ],
    classes: [
      { id: "C001", title: "T.", rule: "R.", oracle: "O.", security: "no" },
      { id: "C002", title: "T.", rule: "R.", oracle: "O.", security: "yes" },
      { id: "C003", title: "T.", rule: "R.", oracle: "O.", security: "no" },
    ],
    classFormats: [
      { class: "C001", format: "x" },
      { class: "C002", format: "x" },
      { class: "C002", format: "y" },
      { class: "C003", format: "api-surface" },
    ],
    findings: [
      { id: "F0001", package: "b", version: "1.0.0", kind: "correctness", method: "review", found: "2026-12-01", title: "T." },
      { id: "F0002", package: "b", version: "1.0.0", kind: "correctness", method: "review", found: "2026-12-01", title: "T." },
    ],
    findingClasses: [
      { finding: "F0001", class: "C002", role: "primary" },
      { finding: "F0002", class: "C001", role: "primary" },
    ],
    upstream: [{ finding: "F0001", at: "2026-12-02T00:00:00Z", state: "issue-open", url: "https://example.org/1" }],
  };

  it("gives the formats of the protocols and the formats of each package", () => {
    expect([...formatsOfPackage(tables, "a")].sort()).toEqual(["api-surface", "package-files", "x"]);
  });

  it("holds a security class with no public finding, and opens a pair with a finding or a common format", () => {
    const record = sweepRecord(tables, [], new Set(["a"]), []);
    expect(record.packages).toEqual([
      { package: "a", installed: true, fails: [], passes: [], open: ["C001", "C003"], excluded: [], waits: [], held: ["C002"] },
      { package: "b", installed: false, fails: [], passes: [], open: ["C001", "C002", "C003"], excluded: [], waits: [], held: [] },
    ]);
    expect(record.pairs).toBe(6);
    expect(record.counts).toEqual({ fails: 0, passes: 0, open: 5, excluded: 0, waits: 0, held: 1 });
  });

  it("gives a pair with no target the state of its first reason, and keeps the results and the held pairs", () => {
    const reasons: SweepReason[] = [
      { state: "excluded", classes: ["C003"], why: "The package has no such part." },
      { state: "waits", installed: false, why: "The rig does not install the package." },
    ];
    const record = sweepRecord(tables, [{ class: "C003", package: "b", fails: false }], new Set(["a"]), reasons);
    expect(record.packages).toEqual([
      { package: "a", installed: true, fails: [], passes: [], open: ["C001"], excluded: ["C003"], waits: [], held: ["C002"] },
      { package: "b", installed: false, fails: [], passes: ["C003"], open: [], excluded: [], waits: ["C001", "C002"], held: [] },
    ]);
  });

  it("keeps a fail of one target when another target of the same package passes, in each order", () => {
    const pass = { class: "C001", package: "a", fails: false };
    const fail = { ...pass, fails: true };
    for (const each of [[pass, fail], [fail, pass]]) expect(sweepRecord(tables, each, new Set()).packages[0]?.fails).toEqual(["C001"]);
    expect(sweepRecord(tables, [pass], new Set()).packages[0]?.passes).toEqual(["C001"]);
  });

  it("refuses a run on a package or a class that the catalog does not have", () => {
    expect(() => sweepRecord(tables, [{ class: "C001", package: "z", fails: false }], new Set())).toThrow("C001 on z");
    expect(() => sweepRecord(tables, [{ class: "C404", package: "a", fails: false }], new Set())).toThrow("C404 on a");
  });

  it("selects pairs by package, class, state and install, and gives one line for each package", () => {
    const record = sweepRecord(tables, [{ class: "C001", package: "a", fails: true }], new Set(["a"]));
    expect(sweepPairs(record, { state: "fails" })).toEqual([{ package: "a", class: "C001", state: "fails", installed: true }]);
    expect(sweepPairs(record, { class: "C003", installed: false }).map((pair) => pair.package)).toEqual(["b"]);
    expect(sweepPairs(record, { package: "a" })).toHaveLength(3);
    expect(sweepText(record).split("\n").filter((line) => line.includes('"package"'))).toHaveLength(2);
    expect(JSON.parse(sweepText(record))).toEqual(record);
  });
});
