import { readFile } from "node:fs/promises";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { formatsOfPackage } from "../class-sweep.ts";
import { textCodecs } from "./adapter-binary.ts";
import { echoAdapters } from "./adapters.ts";

/** The formats whose messages carry a value of the app. Each client of such a format has an adapter. */
const DATA_FORMATS: ReadonlySet<string> = new Set(["binary-codec", "json-http", "json-ws", "length-prefixed-envelope", "text-frame-headers", "socket-lifecycle"]);

/** The clients that read a format and write no message: `hls.js` reads playlists and segments. */
const READERS = ["hls.js"];

/** The names of the packages that an adapter binds, by their names in the catalog. */
const bound = new Set([...echoAdapters, ...textCodecs].map((one) => (one.package === "@aws-amplify/api-graphql" ? "aws-amplify" : one.package)));

/** The adapters that `wanted` takes, as the rows of a test table. */
const rows = (wanted: (adapter: (typeof echoAdapters)[number]) => boolean) => echoAdapters.filter(wanted).map((adapter) => [`${adapter.package} ${adapter.via}`, adapter] as const);

describe("the adapters of the wire formats", () => {
  it("bind each installed client of a format with data, or the client is a reader", async () => {
    const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { readonly dependencies: Readonly<Record<string, string>> };
    const clients = catalog.packages.map((one) => one.name).filter((name) => name in manifest.dependencies);
    const missing = clients.filter((name) => [...formatsOfPackage(catalog, name)].some((format) => DATA_FORMATS.has(format)) && !bound.has(name));
    expect(clients.length).toBeGreaterThan(30);
    expect(missing).toEqual(READERS);
  });

  it("have one adapter for each package and each transport", () => {
    const ids = echoAdapters.map((one) => `${one.package} ${one.via}`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(rows(() => true))("%s gives a value back, and its peer records the bytes", async (_name, adapter) => {
    const session = await adapter.open();
    try {
      expect(await session.echo("wire é 😀")).toBe("wire é 😀");
      if (adapter.carries === "json") expect(await session.echo({ n: 1, list: [true, null] })).toEqual({ n: 1, list: [true, null] });
      if (adapter.via !== "codec") expect(session.sent.length).toBeGreaterThan(0);
    } finally {
      await session.stop();
    }
  });

  it.each(rows((one) => one.json))("%s reads the reply that the option rewrite makes", async (_name, adapter) => {
    const session = await adapter.open({ rewrite: (text) => text.replaceAll("before", "after") });
    try {
      expect(await session.echo("before")).toBe("after");
    } finally {
      await session.stop();
    }
  });
});
