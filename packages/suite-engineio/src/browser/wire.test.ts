// The text form of the values that go between a page and Node.js.
import { describe, expect, it } from "vitest";
import { pack, unpack } from "./wire.ts";

describe("the text form of the browser mode", () => {
  it("keeps text, numbers, lists, bytes and undefined", () => {
    const value = { routes: [{ body: ["a", new Uint8Array([0, 1, 255])], fields: { a: "b" } }], closedAt: undefined, whole: false, at: 1.5 };
    const back = unpack(pack(value));
    expect(back).toEqual(value);
    expect(Object.keys(back as object)).toContain("closedAt");
  });

  it("gives plain bytes for a Buffer, and only the bytes of its view", () => {
    const view = Buffer.from("xhellox").subarray(1, 6);
    const back = unpack(pack(view));
    expect(back).toEqual(new TextEncoder().encode("hello"));
    expect(Buffer.isBuffer(back)).toBe(false);
  });

  it("keeps undefined at the top", () => {
    expect(unpack(pack(undefined))).toBeUndefined();
  });
});
