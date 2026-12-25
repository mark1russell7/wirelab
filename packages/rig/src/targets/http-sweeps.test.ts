import { describe, expect, it } from "vitest";
import { fieldValues, startRecorder } from "./http-callers.ts";
import { causeText, rejection } from "./http-sweeps.ts";

describe("the text of the causes of an error", () => {
  it("has the code of a cause below other errors", () => {
    const refused = Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
    expect(causeText(new Error("outer", { cause: new TypeError("fetch failed", { cause: refused }) }))).toContain("ECONNREFUSED");
    expect(causeText(new Error("fetch failed"))).not.toContain("ECONNREFUSED");
  });

  it("ends for an error that is its own cause", () => {
    const loop = new Error("loop");
    loop.cause = loop;
    expect(causeText(loop)).toContain("loop");
  });
});

describe("the helpers of the HTTP sweeps", () => {
  it("tell a rejection with undefined from a call that resolves", async () => {
    expect(await rejection(() => Promise.reject(undefined))).toEqual({ error: undefined });
    expect(await rejection(() => Promise.resolve(1))).toBeUndefined();
  });

  it("record the target and each field value of a request", async () => {
    const recorder = await startRecorder({ status: 200, headers: {}, body: "" });
    await (await fetch(`${recorder.origin}/a?b=1`, { headers: { "X-Rig": "one" } })).text();
    await recorder.close();
    expect(recorder.requests.map((one) => one.url)).toEqual(["/a?b=1"]);
    expect(fieldValues(recorder.requests[0], "x-rig")).toEqual(["one"]);
    expect(fieldValues(undefined, "x-rig")).toEqual([]);
  });
});
