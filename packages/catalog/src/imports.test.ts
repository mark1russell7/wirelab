import { describe, expect, it } from "vitest";
import {
  type Catalog,
  type ModuleImports,
  type Source,
  addImports,
  catalog,
  catalogProblems,
  clientShare,
  codeSearchCount,
  importQueries,
  priorityOrder,
  rawTables,
} from "./index.ts";

const OLD: Source = { id: "old", at: "2026-11-13T00:00:00Z", what: "An old read." };
const NEW: Source = { id: "new", at: "2026-12-22T00:00:00Z", what: "A new read." };
const row = (source: string, moduleFiles: number, packageFiles = 1000): ModuleImports => ({ package: "big", source, module: "big/socket", moduleFiles, packageFiles });

describe("importQueries", () => {
  it("gives the searches only of a package whose client is a module", () => {
    expect(importQueries([{ name: "big", family: "f", entry: "big/socket" }, { name: "small", family: "f" }, { name: "root", family: "f", entry: "root" }])).toEqual([
      { package: "big", module: "big/socket", moduleFiles: '"big/socket"', packageFiles: '"big" filename:package.json' },
    ]);
  });
});

describe("codeSearchCount", () => {
  it("gives the count of a complete search", () => {
    expect(codeSearchCount({ total_count: 5840, incomplete_results: false, items: [] })).toBe(5840);
    expect(codeSearchCount({ total_count: 0, incomplete_results: false })).toBe(0);
  });

  it("refuses a search that GitHub cut, and an answer with no count", () => {
    expect(() => codeSearchCount({ total_count: 12, incomplete_results: true })).toThrow(/before it was complete/);
    expect(() => codeSearchCount({ total_count: 12 })).toThrow(/before it was complete/);
    for (const body of [null, undefined, "text", {}, { total_count: "12" }, { total_count: -1 }, { total_count: 1.5 }]) {
      expect(() => codeSearchCount(body)).toThrow(/has no count/);
    }
  });
});

describe("clientShare", () => {
  it("gives the quotient of the counts, and 1 as its limit", () => {
    expect(clientShare(row("s", 10))).toBe(0.01);
    expect(clientShare(row("s", 0))).toBe(0);
    expect(clientShare(row("s", 3000))).toBe(1);
  });
});

describe("addImports", () => {
  it("adds the source and its rows, and keeps the old rows", () => {
    expect(addImports({ sources: [OLD], moduleImports: [row("old", 1)] }, NEW, [row("new", 2)])).toEqual({ sources: [OLD, NEW], moduleImports: [row("old", 1), row("new", 2)] });
  });

  it("throws for a source id that the tables already have, and for a row of a different source", () => {
    expect(() => addImports({ sources: [OLD], moduleImports: [] }, OLD, [])).toThrow(/already has the source old/);
    expect(() => addImports({ sources: [OLD], moduleImports: [] }, NEW, [row("old", 1)])).toThrow(/not a row of the read new/);
  });
});

describe("the check of the import counts", () => {
  const source = (rawTables.sources[0] as Source).id;
  const good = { package: "rxjs", source, module: "rxjs/webSocket", moduleFiles: 1, packageFiles: 2 };
  const problems = (bad: object): string[] => catalogProblems({ ...rawTables, moduleImports: [bad] });

  it("accepts the counts of the module that the package names as its entry", () => {
    expect(problems(good)).toEqual([]);
  });

  it("refuses a different module, a missing package, a missing source and a count of no manifest", () => {
    expect(problems({ ...good, module: "rxjs/ajax" })).toEqual(["moduleImports rxjs: the module rxjs/ajax is not the entry of the package."]);
    expect(problems({ ...good, package: "missing" })).toContain("moduleImports missing names missing, and that row is not in the catalog.");
    expect(problems({ ...good, source: "missing" })).toEqual(["moduleImports rxjs names missing, and that row is not in the catalog."]);
    expect(problems({ ...good, packageFiles: 0 })).toEqual(["moduleImports[0].packageFiles is not an order from 1."]);
  });
});

describe("the priority order with a client share", () => {
  const usage = (name: string, value: number) => ({ package: name, source: "old", metric: "npm-downloads-week" as const, value });
  const tables = (moduleImports: readonly ModuleImports[]): Catalog => ({
    ...(Object.fromEntries(Object.keys(catalog).map((table) => [table, []])) as unknown as Catalog),
    packages: [{ name: "big", family: "f", entry: "big/socket" }, { name: "mid", family: "f" }, { name: "low", family: "f" }],
    sources: [OLD, NEW],
    usage: [usage("big", 1_000_000), usage("mid", 50_000), usage("low", 500)],
    moduleImports,
  });
  const names = (moduleImports: readonly ModuleImports[]): string[] => priorityOrder(tables(moduleImports)).map((one) => one.package);

  it("counts all users of a package with no import counts", () => {
    expect(names([])).toEqual(["big", "mid", "low"]);
    expect(priorityOrder(tables([]))[0]?.client).toBeNull();
  });

  it("multiplies the measures by the share of the newest read, and keeps the raw value", () => {
    expect(names([row("new", 10)])).toEqual(["mid", "big", "low"]);
    const big = priorityOrder(tables([row("new", 10), row("old", 900)])).find((one) => one.package === "big");
    expect(big?.client).toEqual({ module: "big/socket", share: 0.01, moduleFiles: 10, packageFiles: 1000, source: "new" });
    expect(big?.shares[0]?.value).toBe(1_000_000);
    expect(big?.reach).toBe(0.5);
    // The newest source wins, also when its row comes first.
    expect(names([row("new", 900), row("old", 0)])).toEqual(["big", "mid", "low"]);
  });
});

describe("the import counts of the catalog", () => {
  it("give each package with an entry a share below 1", () => {
    const measured = new Set(catalog.moduleImports.map((one) => one.package));
    expect(importQueries(catalog.packages).filter((one) => !measured.has(one.package))).toEqual([]);
    for (const one of priorityOrder(catalog)) if (one.client !== null) expect(one.client.share, one.package).toBeLessThan(1);
  });
});
