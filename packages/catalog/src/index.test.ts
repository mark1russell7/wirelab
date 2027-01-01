import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Catalog, RIG_GATE_DAY, TABLE_FILES, catalog, catalogProblems, priorityOrder, rawTables, tableText } from "./index.ts";

const dataDir = join(import.meta.dirname, "data");

describe("the tables of the catalog", () => {
  it("have no problem", () => {
    expect(catalogProblems(rawTables)).toEqual([]);
  });

  it("are each in the canonical form of their file", () => {
    for (const [table, file] of Object.entries(TABLE_FILES) as [keyof Catalog, string][]) {
      const text = readFileSync(join(dataDir, file), "utf8").replace(/\r\n/g, "\n");
      expect(text, file).toBe(tableText(table, catalog[table]));
    }
  });

  it("name only probe files that exist", () => {
    const repoRoot = join(import.meta.dirname, "..", "..", "..");
    const missing = catalog.probes.filter((p) => p.file !== undefined && !existsSync(join(repoRoot, p.file)));
    expect(missing).toEqual([]);
  });

  it("name only report texts that exist, in the folder of their finding", () => {
    const repoRoot = join(import.meta.dirname, "..", "..", "..");
    const named = catalog.upstream.flatMap((row) =>
      [...(row.note ?? "").matchAll(/repros\/\S+\/issue\.md/g)].map(([path]) => ({ finding: row.finding, path })),
    );
    expect(named.map((text) => text.finding)).toEqual(expect.arrayContaining(["F0254", "F0260"]));
    const wrong = named.filter((text) => !text.path.includes(`/${text.finding}`) || !existsSync(join(repoRoot, text.path)));
    expect(wrong).toEqual([]);
  });

  it("give each package a protocol, and each library protocol a package", () => {
    const spoken = new Set(catalog.packageProtocols.map((s) => s.package));
    expect(catalog.packages.filter((p) => !spoken.has(p.name))).toEqual([]);
  });
});

describe("the check", () => {
  const base = (): Record<keyof Catalog, unknown[]> => ({
    families: [{ id: "f", order: 1, title: "F", what: "F." }],
    transports: [],
    transportGlobals: [],
    packageTransports: [],
    dependencyTransports: [],
    protocols: [{ id: "p", name: "P", family: "f", kind: "protocol", client: "library" }],
    packages: [{ name: "a", family: "f" }],
    packageProtocols: [{ package: "a", protocol: "p" }],
    packageLinks: [],
    sources: [{ id: "s", at: "2026-11-13T00:00:00Z", what: "S." }],
    registry: [],
    usage: [],
    moduleImports: [],
    repositories: [],
    packageRepositories: [],
    policies: [],
    suites: [{ id: "t", name: "T", subject: "client", url: "https://example.org/t" }],
    suiteProtocols: [{ suite: "t", protocol: "p" }],
    runs: [],
    findings: [],
    upstream: [],
    formats: [{ id: "x", title: "X", what: "X." }],
    classes: [],
    classFormats: [],
    protocolFormats: [{ protocol: "p", format: "x" }],
    classDimensions: [],
    findingClasses: [],
    probes: [],
  });

  it("accepts a valid catalog", () => {
    expect(catalogProblems(base())).toEqual([]);
  });

  it("finds a broken key", () => {
    const raw = base();
    raw.packageProtocols.push({ package: "a", protocol: "missing" });
    expect(catalogProblems(raw)).toEqual(["packageProtocols[1].protocol names missing, and no row of protocols has it."]);
  });

  it("finds each row that names no row, and it does not start the other rules then", () => {
    const raw = base();
    raw.packageRepositories.push({ package: "a", repository: "o/missing" });
    raw.policies.push({ repository: "o/gone", topic: "security", checked: "2026-11-13", value: "dco", evidence: "https://example.org/o/gone/SECURITY.md" });
    raw.protocolFormats.push({ protocol: "z", format: "y" });
    raw.classFormats.push({ class: "C404", format: "x" });
    raw.findingClasses.push({ finding: "F0404", class: "C404", role: "secondary" });
    raw.upstream.push({ finding: "F0009", at: "2026-11-14T14:00:00Z", state: "closed" });
    expect(catalogProblems(raw)).toEqual([
      "packageRepositories[0].repository names o/missing, and no row of repositories has it.",
      "policies[0].repository names o/gone, and no row of repositories has it.",
      "upstream[0].finding names F0009, and no row of findings has it.",
      "classFormats[0].class names C404, and no row of classes has it.",
      "protocolFormats[1].protocol names z, and no row of protocols has it.",
      "protocolFormats[1].format names y, and no row of formats has it.",
      "findingClasses[0].finding names F0404, and no row of findings has it.",
      "findingClasses[0].class names C404, and no row of classes has it.",
    ]);
  });

  it("finds a second row with the id of a family, a source or a run, because the key of these tables is not the id", () => {
    const raw = base();
    raw.families.push({ id: "f", order: 2, title: "F", what: "F." });
    raw.sources.push({ id: "s", at: "2026-11-14T00:00:00Z", what: "S." });
    const run = { id: "r1", suite: "t", package: "a", version: "1.0.0", at: "2026-11-14T10:00:00Z", url: "https://example.org/run/1", passed: 9, failed: 1 };
    raw.runs.push(run, { ...run, at: "2026-11-15T10:00:00Z" });
    expect(catalogProblems(raw)).toEqual(["families[1].id repeats f.", "sources[1].id repeats s.", "runs[1].id repeats r1."]);
  });

  it("finds a day and a time that are not in the calendar", () => {
    const raw = base();
    raw.repositories.push({ id: "o/r", url: "https://example.org/o/r" });
    raw.policies.push({ repository: "o/r", topic: "cla", checked: "2026-02-30", value: "dco", evidence: "https://example.org/o/r/CONTRIBUTING.md" });
    raw.sources.push({ id: "s2", at: "2026-13-01T00:00:00Z", what: "S." });
    const problems = catalogProblems(raw);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^sources\[1\]\.at is not a UTC time/);
    expect(problems[1]).toMatch(/^policies\[0\]\.checked is not a day/);
  });

  it("finds an unknown field, a value outside its set and a duplicate key", () => {
    const raw = base();
    raw.packages.push({ name: "a", family: "f", color: "red" });
    raw.protocols[0] = { id: "p", name: "P", family: "f", kind: "protocol", client: "maybe" };
    expect(catalogProblems(raw)).toEqual([
      "protocols[0].client is not one of library, native, none.",
      "packages[1] has the unknown field color.",
      "packages[1] repeats the key a.",
    ]);
  });

  it("finds a policy with a value outside its topic", () => {
    const raw = base();
    raw.repositories.push({ id: "o/r", url: "https://example.org/o/r" });
    raw.policies.push(
      { repository: "o/r", topic: "cla", checked: "2026-11-13", value: "dco", evidence: "https://example.org/o/r/CONTRIBUTING.md" },
      { repository: "o/r", topic: "ai", checked: "2026-11-13", value: "dco", evidence: "https://example.org/o/r/CONTRIBUTING.md" },
    );
    expect(catalogProblems(raw)).toEqual(["policies o/r ai: dco is not one of none-stated, allowed, disclosure, refused."]);
  });

  it("finds a library protocol that no package speaks", () => {
    const raw = base();
    raw.protocols.push({ id: "q", name: "Q", family: "f", kind: "protocol", client: "library" });
    raw.protocolFormats.push({ protocol: "q", format: "x" });
    expect(catalogProblems(raw)).toEqual(["protocols q has the client kind library, and no package speaks it."]);
  });
});

describe("the check of the ledger", () => {
  const RUN = { id: "r1", suite: "t", package: "a", version: "1.0.0", at: "2026-11-14T10:00:00Z", url: "https://example.org/run/1", passed: 9, failed: 1 };
  const classTables = (): Pick<Record<keyof Catalog, unknown[]>, "formats" | "classes" | "classFormats" | "protocolFormats" | "classDimensions" | "findingClasses" | "probes"> => ({
    formats: [{ id: "x", title: "X", what: "X." }],
    classes: [{ id: "C001", title: "T.", rule: "R.", oracle: "O.", security: "no" }],
    classFormats: [{ class: "C001", format: "x" }],
    protocolFormats: [
      { protocol: "p", format: "x" },
      { protocol: "q", format: "x" },
    ],
    classDimensions: [
      { class: "C001", dimension: "d", order: 1, value: "v" },
      { class: "C001", dimension: "d", order: 2, value: " " },
    ],
    findingClasses: [{ finding: "F0001", class: "C001", role: "primary" }],
    probes: [{ class: "C001", state: "planned" }],
  });
  const FINDING = { id: "F0001", package: "a", version: "1.0.0", kind: "conformance", method: "suite", found: "2026-11-14", title: "T.", run: "r1" };
  const ledger = (): Record<keyof Catalog, unknown[]> => ({
    families: [{ id: "f", order: 1, title: "F", what: "F." }],
    transports: [],
    transportGlobals: [],
    packageTransports: [],
    dependencyTransports: [],
    protocols: [
      { id: "p", name: "P", family: "f", kind: "protocol", client: "library" },
      { id: "q", name: "Q", family: "f", kind: "protocol", client: "library" },
    ],
    packages: [
      { name: "a", family: "f" },
      { name: "b", family: "f" },
    ],
    packageProtocols: [
      { package: "a", protocol: "p" },
      { package: "b", protocol: "q" },
    ],
    packageLinks: [],
    sources: [],
    registry: [],
    usage: [],
    moduleImports: [],
    repositories: [],
    packageRepositories: [],
    policies: [],
    suites: [{ id: "t", name: "T", subject: "client", url: "https://example.org/t" }],
    suiteProtocols: [{ suite: "t", protocol: "p" }],
    runs: [RUN],
    findings: [FINDING],
    upstream: [
      { finding: "F0001", at: "2026-11-14T11:00:00Z", state: "issue-open", url: "https://example.org/issues/1" },
      { finding: "F0001", at: "2026-11-15T09:00:00Z", state: "pr-open", url: "https://example.org/pull/2" },
    ],
    ...classTables(),
  });

  it("accepts a valid ledger", () => {
    expect(catalogProblems(ledger())).toEqual([]);
  });

  it("finds a suite with no protocol, and a run of a package that speaks no protocol of its suite", () => {
    const raw = ledger();
    raw.suites.push({ id: "u", name: "U", subject: "server", url: "https://example.org/u" });
    raw.runs.push({ ...RUN, id: "r2", package: "b" });
    expect(catalogProblems(raw)).toEqual(["suites u tests no protocol.", "runs r2: the package b speaks no protocol of the suite t."]);
  });

  it("finds a finding with a bad id, a suite finding with no run, and a run of another package", () => {
    const raw = ledger();
    raw.findings.push({ ...FINDING, id: "bug-1", run: undefined }, { ...FINDING, id: "F0002", package: "b" });
    raw.findings = raw.findings.map((f) => JSON.parse(JSON.stringify(f)) as unknown);
    expect(catalogProblems(raw)).toEqual([
      "findings bug-1 is not an id of the form F0001.",
      "findings bug-1: a finding of a suite names its run, and only such a finding.",
      "findings F0002: the run r1 tested a, not b.",
      "findings bug-1 has no upstream row. Add its report, or the state report-waits or no-report with the reason.",
      "findings F0002 has no upstream row. Add its report, or the state report-waits or no-report with the reason.",
      "findings bug-1 has no primary class.",
      "findings F0002 has no primary class.",
    ]);
  });

  it("keeps a security finding out until its advisory is public, and out of public issues", () => {
    const raw = ledger();
    raw.findings[0] = { ...FINDING, kind: "security" };
    expect(catalogProblems(raw)).toEqual([
      "findings F0001: a security finding has its public advisory, and only a security finding.",
      "upstream F0001: a security finding never has a public issue.",
    ]);
  });

  it("finds an upstream state before the finding, a public state with no URL and a private state with a URL", () => {
    const raw = ledger();
    raw.upstream = [
      { finding: "F0001", at: "2026-11-13T23:00:00Z", state: "pr-open", url: "https://example.org/pull/2" },
      { finding: "F0001", at: "2026-11-14T12:00:00Z", state: "merged" },
      { finding: "F0001", at: "2026-11-14T13:00:00Z", state: "held-cla", url: "https://example.org/held" },
      { finding: "F0001", at: "2026-11-14T14:00:00Z", state: "reported-privately" },
    ];
    expect(catalogProblems(raw)).toEqual([
      "upstream F0001: the state pr-open at 2026-11-13T23:00:00Z is before the day of the finding.",
      "upstream F0001: the state merged needs its URL.",
      "upstream F0001: the state held-cla is private, so it has no URL.",
      "upstream F0001: only a security finding goes through the private channel.",
    ]);
  });

  it("accepts a finding that is not upstream only with a reason and no URL", () => {
    const raw = ledger();
    raw.upstream = [{ finding: "F0001", at: "2026-11-14T11:00:00Z", state: "no-report", note: "An upstream test pins the behavior." }];
    expect(catalogProblems(raw)).toEqual([]);
    raw.upstream = [
      { finding: "F0001", at: "2026-11-14T11:00:00Z", state: "report-waits" },
      { finding: "F0001", at: "2026-11-14T12:00:00Z", state: "no-report", note: "N.", url: "https://example.org/1" },
    ];
    expect(catalogProblems(raw)).toEqual([
      "upstream F0001: the state report-waits gives its reason in the note, and it has no URL.",
      "upstream F0001: the state no-report gives its reason in the note, and it has no URL.",
    ]);
    raw.upstream = [];
    expect(catalogProblems(raw)).toEqual(["findings F0001 has no upstream row. Add its report, or the state report-waits or no-report with the reason."]);
  });

  it("finds a class with no format, no dimension or no probe, and a bad id", () => {
    const raw = ledger();
    raw.classes.push({ id: "C002", title: "T.", rule: "R.", oracle: "O.", security: "yes", cwe: "CWE-1321" }, { id: "K9", title: "T.", rule: "R.", oracle: "O.", security: "no", cwe: "1321" });
    raw.classFormats.push({ class: "K9", format: "x" });
    raw.probes.push({ class: "K9", state: "planned" });
    expect(catalogProblems(raw)).toEqual([
      "classes K9 is not an id of the form C001.",
      "classes K9: 1321 is not an id of the form CWE-20.",
      "classes C002 has no format.",
      "classes C002 has no dimension.",
      "classes C002 has no probe.",
      "classes K9 has no dimension.",
    ]);
  });

  it("gives a layerReason to each class with the layer in-process, and only to such a class", () => {
    const raw = ledger();
    raw.classes.push(
      { id: "C002", title: "T.", rule: "R.", oracle: "O.", security: "no", layer: "in-process", layerReason: "The probe reads bytes in memory." },
      { id: "C003", title: "T.", rule: "R.", oracle: "O.", security: "no", layer: "in-process" },
      { id: "C004", title: "T.", rule: "R.", oracle: "O.", security: "no", layer: "wire", layerReason: "A peer sends the input." },
    );
    for (const id of ["C002", "C003", "C004"]) {
      raw.classFormats.push({ class: id, format: "x" });
      raw.classDimensions.push({ class: id, dimension: "d", order: 1, value: "v" });
      raw.probes.push({ class: id, state: "planned" });
    }
    expect(catalogProblems(raw)).toEqual([
      "classes C003: a class with the layer in-process gives its layerReason, and only such a class.",
      "classes C004: a class with the layer in-process gives its layerReason, and only such a class.",
    ]);
  });

  it("finds a protocol with no format, and a format that each package has", () => {
    const raw = ledger();
    raw.formats.push({ id: "api-surface", title: "A", what: "A." });
    raw.protocolFormats = [{ protocol: "p", format: "api-surface" }];
    expect(catalogProblems(raw)).toEqual([
      "protocolFormats p: each package has the format api-surface, so no protocol has it.",
      "protocols q has no format.",
    ]);
  });

  it("finds a class layer that is not wire or in-process", () => {
    const raw = ledger();
    raw.classes.push({ id: "C002", title: "T.", rule: "R.", oracle: "O.", security: "no", layer: "memory" });
    expect(catalogProblems(raw)).toEqual(["classes[1].layer is not one of wire, in-process."]);
  });

  it("gives each finding one primary class, and a probe its file only when it is written or proven", () => {
    const raw = ledger();
    raw.classes.push({ id: "C002", title: "T.", rule: "R.", oracle: "O.", security: "no" });
    raw.classFormats.push({ class: "C002", format: "x" });
    raw.classDimensions.push({ class: "C002", dimension: "d", order: 1, value: "v" });
    raw.findingClasses.push({ finding: "F0001", class: "C002", role: "primary" });
    raw.probes = [
      { class: "C001", state: "planned", file: "rig/c001.ts" },
      { class: "C002", state: "written" },
    ];
    expect(catalogProblems(raw)).toEqual([
      "findingClasses F0001 has more than one primary class.",
      "probes C001: a written or proven probe names its file, and only such a probe.",
      "probes C002: a written or proven probe names its file, and only such a probe.",
    ]);
  });

  it("accepts a finding of the gate day only when the probe of its primary class is proven", () => {
    const raw = ledger();
    raw.findings = [{ ...FINDING, found: RIG_GATE_DAY }];
    raw.upstream = [{ finding: "F0001", at: `${RIG_GATE_DAY}T01:00:00Z`, state: "report-waits", note: "A person sends it." }];
    expect(catalogProblems(raw)).toEqual(["findings F0001: the probe of its class C001 is not proven."]);
    raw.probes = [{ class: "C001", state: "written", file: "rig/c001.ts" }];
    expect(catalogProblems(raw)).toEqual(["findings F0001: the probe of its class C001 is not proven."]);
    raw.probes = [{ class: "C001", state: "proven", file: "rig/c001.ts" }];
    expect(catalogProblems(raw)).toEqual([]);
  });
});

describe("the priority order", () => {
  const fixture = (): Catalog => ({
    families: [{ id: "f", order: 1, title: "F", what: "F." }],
    transports: [],
    transportGlobals: [],
    packageTransports: [],
    dependencyTransports: [],
    protocols: [{ id: "p", name: "P", family: "f", kind: "protocol", client: "library" }],
    packages: ["a", "b", "c", "d"].map((name) => ({ name, family: "f" })),
    packageProtocols: ["a", "b", "c", "d"].map((name) => ({ package: name, protocol: "p" })),
    packageLinks: [],
    sources: [
      { id: "old", at: "2026-11-01T00:00:00Z", what: "Old." },
      { id: "new", at: "2026-11-13T00:00:00Z", what: "New." },
    ],
    registry: [{ package: "a", source: "new", version: "1.0.0", packumentModified: "2026-11-01", deprecated: "Use b." }],
    usage: [
      { package: "a", source: "new", metric: "npm-downloads-week", value: 1000 },
      { package: "b", source: "new", metric: "npm-downloads-week", value: 100 },
      { package: "c", source: "old", metric: "npm-downloads-week", value: 5000 },
      { package: "c", source: "new", metric: "npm-downloads-week", value: 10 },
    ],
    moduleImports: [],
    repositories: [{ id: "o/r", url: "https://example.org/o/r" }],
    packageRepositories: [],
    policies: [],
    suites: [],
    suiteProtocols: [],
    runs: [],
    findings: [],
    upstream: [],
    formats: [{ id: "x", title: "X", what: "X." }],
    classes: [],
    classFormats: [],
    protocolFormats: [{ protocol: "p", format: "x" }],
    classDimensions: [],
    findingClasses: [],
    probes: [],
  });

  it("puts the most used package first, and a package with no measure last", () => {
    const order = priorityOrder(fixture());
    expect(order.map((r) => r.package)).toEqual(["b", "c", "a", "d"]);
    expect(order.map((r) => r.place)).toEqual([1, 2, 3, 4]);
    expect(order[3]?.score).toBeNull();
    expect(order[3]?.reasons).toEqual(["no measure of use yet"]);
  });

  it("reads the newest source of each measure", () => {
    const c = priorityOrder(fixture()).find((r) => r.package === "c");
    expect(c?.shares).toEqual([{ metric: "npm-downloads-week", value: 10, source: "new", share: 0.5 / 3 }]);
  });

  it("multiplies the reach of a deprecated package by the landing factor", () => {
    const a = priorityOrder(fixture()).find((r) => r.package === "a");
    expect(a?.reach).toBeCloseTo(2.5 / 3);
    expect(a?.landing).toBe(0.1);
    expect(a?.score).toBeCloseTo(0.25 / 3);
    expect(a?.reasons).toEqual(["deprecated on npm: Use b."]);
  });

  it("multiplies the reach by the factors of the latest AI and CLA policies of the repository", () => {
    const f = fixture();
    const evidence = "https://example.org/o/r/CONTRIBUTING.md";
    const policies = [
      { repository: "o/r", topic: "ai" as const, checked: "2026-11-01", value: "none-stated", evidence },
      { repository: "o/r", topic: "ai" as const, checked: "2026-11-13", value: "refused", evidence },
      { repository: "o/r", topic: "cla" as const, checked: "2026-11-01", value: "cla", evidence },
      { repository: "o/r", topic: "cla" as const, checked: "2026-11-13", value: "none", evidence },
    ];
    const order = priorityOrder({ ...f, packageRepositories: [{ package: "b", repository: "o/r" }], policies });
    const b = order.find((r) => r.package === "b");
    expect(b?.landing).toBe(0.2);
    expect(b?.reasons).toEqual(["the repository o/r refuses contributions that an AI made (checked 2026-11-13)"]);
    const withCla = priorityOrder({ ...f, packageRepositories: [{ package: "b", repository: "o/r" }], policies: policies.slice(2, 3) });
    expect(withCla.find((r) => r.package === "b")?.landing).toBe(0.5);
    expect(order.find((r) => r.package === "c")?.landing).toBe(1);
  });

  it("gives a package of an archived repository the factor once, also when npm deprecates it", () => {
    const f = fixture();
    const evidence = "https://example.org/o/r";
    const policies = [{ repository: "o/r", topic: "contributions" as const, checked: "2026-11-13", value: "archived", evidence }];
    const packageRepositories = [
      { package: "a", repository: "o/r" },
      { package: "b", repository: "o/r" },
    ];
    const order = priorityOrder({ ...f, packageRepositories, policies });
    expect(order.find((r) => r.package === "b")?.landing).toBe(0.1);
    expect(order.find((r) => r.package === "b")?.reasons).toEqual(["the repository o/r is archived (checked 2026-11-13)"]);
    expect(order.find((r) => r.package === "a")?.landing).toBe(0.1);
    expect(order.find((r) => r.package === "a")?.reasons).toEqual(["deprecated on npm: Use b.", "the repository o/r is archived (checked 2026-11-13)"]);
  });

  it("gives a package of a repository that takes pull requests only from collaborators its factor", () => {
    const f = fixture();
    const evidence = "https://example.org/o/r";
    const policies = [
      { repository: "o/r", topic: "contributions" as const, checked: "2026-11-13", value: "open", evidence },
      { repository: "o/r", topic: "contributions" as const, checked: "2026-11-14", value: "collaborators-only", evidence },
    ];
    const order = priorityOrder({ ...f, packageRepositories: [{ package: "b", repository: "o/r" }], policies });
    expect(order.find((r) => r.package === "b")?.landing).toBe(0.3);
    expect(order.find((r) => r.package === "b")?.reasons).toEqual([
      "the repository o/r takes pull requests only from its collaborators (checked 2026-11-14)",
    ]);
    const reopened = priorityOrder({ ...f, packageRepositories: [{ package: "b", repository: "o/r" }], policies: policies.slice(0, 1) });
    expect(reopened.find((r) => r.package === "b")?.landing).toBe(1);
  });

  it("gives a package of an unmaintained repository its factor, but not twice with deprecated", () => {
    const f = fixture();
    const evidence = "https://example.org/o/r#readme";
    const policies = [
      { repository: "o/r", topic: "contributions" as const, checked: "2026-11-16", value: "open", evidence },
      { repository: "o/r", topic: "contributions" as const, checked: "2026-11-18", value: "unmaintained", evidence },
    ];
    const packageRepositories = [
      { package: "a", repository: "o/r" },
      { package: "b", repository: "o/r" },
    ];
    const order = priorityOrder({ ...f, packageRepositories, policies });
    expect(order.find((r) => r.package === "b")?.landing).toBe(0.1);
    expect(order.find((r) => r.package === "b")?.reasons).toEqual(["the owner of o/r keeps no maintenance (checked 2026-11-18)"]);
    expect(order.find((r) => r.package === "a")?.landing).toBe(0.1);
    expect(order.find((r) => r.package === "c")?.landing).toBe(1);
  });

  it("gives a dormant package its factor, but not with a deprecation or an unmaintained repository", () => {
    const f = fixture();
    const registry = [
      ...f.registry,
      { package: "b", source: "new", version: "1.0.0", packumentModified: "2023-11-13" },
      { package: "c", source: "new", version: "1.0.0", packumentModified: "2023-11-15" },
      { package: "a", source: "old", version: "0.9.0", packumentModified: "2020-01-01" },
    ];
    const order = priorityOrder({ ...f, registry });
    const b = order.find((r) => r.package === "b");
    expect(b?.landing).toBe(0.1);
    expect(b?.reasons).toEqual(["no release on npm for 3 years: the npm document is unchanged since 2023-11-13 (source new)"]);
    expect(order.find((r) => r.package === "c")?.landing).toBe(1);
    expect(order.find((r) => r.package === "a")?.landing).toBe(0.1);
    expect(order.find((r) => r.package === "a")?.reasons).toEqual(["deprecated on npm: Use b."]);

    const evidence = "https://example.org/o/r#readme";
    const policies = [{ repository: "o/r", topic: "contributions" as const, checked: "2026-11-18", value: "unmaintained", evidence }];
    const packageRepositories = [{ package: "b", repository: "o/r" }];
    const both = priorityOrder({ ...f, registry, packageRepositories, policies }).find((r) => r.package === "b");
    expect(both?.landing).toBe(0.1);
    expect(both?.reasons).toEqual(["the owner of o/r keeps no maintenance (checked 2026-11-18)"]);
  });

  it("gives a package with a closed source the factor of its vendor", () => {
    const f = fixture();
    const evidence = "https://vendor.example/package.json";
    const policies = [{ repository: "vendor.example", topic: "contributions" as const, checked: "2026-11-16", value: "closed", evidence }];
    const order = priorityOrder({ ...f, packageRepositories: [{ package: "b", repository: "vendor.example" }], policies });
    expect(order.find((r) => r.package === "b")?.landing).toBe(0.2);
    expect(order.find((r) => r.package === "b")?.reasons).toEqual([
      "the source is closed, and only its vendor vendor.example can apply a fix (checked 2026-11-16)",
    ]);
    expect(order.find((r) => r.package === "c")?.landing).toBe(1);
  });

  it("gives equal values the mean rank", () => {
    const f = fixture();
    const usage = f.usage.map((u) => (u.package === "b" ? { ...u, value: 1000 } : u));
    const order = priorityOrder({ ...f, registry: [], usage });
    expect(order.find((r) => r.package === "a")?.reach).toBe(order.find((r) => r.package === "b")?.reach);
  });
});
