import { describe, expect, it } from "vitest";
import { readableFor, scriptedServerClose, scriptedServerRecords, scriptedServerStart } from "./commands.ts";
import { pack, unpack } from "./wire.ts";

const page = "http://localhost:63315";

/** The fields that let a page of another origin read a reply. */
const forPage = { "access-control-allow-origin": page, "access-control-allow-credentials": "true" };

describe("the scripted servers of a page", () => {
  it("lets the page read each reply, and also the reply of a request with no route", () => {
    const options = readableFor({ routes: [{ path: "/a", replies: [{ body: "one", fields: { etag: "1" } }, { status: 204 }] }] }, page);
    expect(options.routes[0]?.replies.map((reply) => reply.fields)).toEqual([{ etag: "1", ...forPage }, forPage]);
    expect(options.unmatched).toEqual({ status: 404, fields: forPage });
  });

  it("starts a server, gives its records and closes it", async () => {
    const started = unpack(await scriptedServerStart(undefined, pack({ routes: [{ path: "/a", replies: [{ body: "one" }] }] }), page)) as { readonly id: number; readonly url: string };
    const empty = await scriptedServerRecords(undefined, started.id, "");
    const change = scriptedServerRecords(undefined, started.id, empty);
    const reply = await fetch(`${started.url}/a`);
    expect([await reply.text(), reply.headers.get("access-control-allow-origin")]).toEqual(["one", page]);
    expect(unpack(await change)).toMatchObject({ requests: [{ method: "GET", target: "/a" }], webSockets: [] });
    expect(unpack(await scriptedServerClose(undefined, started.id))).toMatchObject({ requests: [{ target: "/a" }] });
    expect([await scriptedServerRecords(undefined, started.id, ""), await scriptedServerClose(undefined, started.id)]).toEqual(["", ""]);
  });
});
