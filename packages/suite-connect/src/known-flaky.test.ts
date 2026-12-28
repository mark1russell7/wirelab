// The known flaky lists are data of the runner. A flaky case can fail with a green run, thus a wide pattern hides faults.
// These tests hold each list to the cases that depend on time, and to the TLS cases that pass by chance.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clients } from "./clients.ts";

const folder = new URL("../conformance/", import.meta.url);

/** The suites of the runner whose verdict depends on the time that a call uses. */
const TIMING_SUITES: readonly string[] = ["Deadline Propagation", "Timeouts"];

/**
 * The clients on `@grpc/grpc-js`. No TLS connection of these clients opens (grpc/grpc-node#3127), thus some TLS cases
 * pass by chance. Only these clients can have flaky cases of these suites, and each pattern must have `TLS:true`.
 */
const TLS_CLIENTS: readonly string[] = ["grpc-js", "protobuf-ts-grpc"];
const TLS_SUITES: readonly string[] = ["Client Cancellation", "HTTP to RPC Code Mapping"];

/** This function gives the patterns of a list of the runner. A line that starts with `#` is a comment. */
function patternsOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** This function gives the patterns of the known flaky list of `client` that can name a case with no dependence on time. */
function widePatterns(client: string, patterns: readonly string[]): string[] {
  return patterns.filter((pattern) => {
    const [suite = "", ...parts] = pattern.split("/");
    if (TIMING_SUITES.includes(suite)) return false;
    return !(TLS_CLIENTS.includes(client) && TLS_SUITES.includes(suite) && parts.includes("TLS:true"));
  });
}

function listOf(kind: "known-flaky" | "known-failing", client: string): string[] {
  return patternsOf(readFileSync(new URL(`${kind}-${client}.txt`, folder), "utf8"));
}

describe("the known flaky lists", () => {
  it("are one list for each client", () => {
    const names = readdirSync(folder).filter((name) => name.startsWith("known-flaky-"));
    expect(names.toSorted()).toEqual(Object.keys(clients).map((client) => `known-flaky-${client}.txt`).toSorted());
  });

  it.each(Object.keys(clients))("%s: each pattern names only cases that depend on time, or a TLS case that passes by chance", (client) => {
    expect(widePatterns(client, listOf("known-flaky", client))).toEqual([]);
  });

  it.each(Object.keys(clients))("%s: the list has the cases of the propagation of a deadline", (client) => {
    expect(listOf("known-flaky", client).some((pattern) => pattern.startsWith("Deadline Propagation/"))).toBe(true);
  });

  it.each(Object.keys(clients))("%s: no pattern is also a known failure", (client) => {
    const failing = new Set(listOf("known-failing", client));
    expect(listOf("known-flaky", client).filter((pattern) => failing.has(pattern))).toEqual([]);
  });

  it("refuse a pattern of a case that does not depend on time", () => {
    expect(widePatterns("connect-node", ["Basic/**", "**", "**/Timeouts/**", "Client Cancellation/**/TLS:true/**"])).toHaveLength(4);
    expect(widePatterns("grpc-js", ["Client Cancellation/**/TLS:false/**", "Errors/**/TLS:true/**"])).toHaveLength(2);
  });
});
