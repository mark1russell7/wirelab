import { checkFaultPlan, faultPlan } from "@mark1russell7/rigor-chaos";
import { describe, expect, it } from "vitest";
import { CONTAINER_FAULT_KINDS, CONTAINER_SPEC, containerPlan, containerSeed } from "./plan.ts";
import { portOf, portPairs, portRange } from "./ports.ts";

describe("the fault plan of the rung container", () => {
  it("has only faults that keep each byte and its order, on the replies of the peer", () => {
    for (const port of portRange("ports", "9200-9215")) {
      const plan = containerPlan(port);
      expect(checkFaultPlan(plan)).toEqual([]);
      expect(plan.faults.length).toBe(CONTAINER_SPEC.connections * CONTAINER_SPEC.perConnection);
      expect(plan.faults.filter((fault) => !(CONTAINER_FAULT_KINDS as readonly string[]).includes(fault.kind) || fault.direction !== "down")).toEqual([]);
    }
  });

  it("gives the same plan again for a port, and a different plan for a different port", () => {
    expect(containerPlan(9200)).toEqual(containerPlan(9200));
    expect(containerPlan(9200).faults).not.toEqual(containerPlan(9201).faults);
  });

  it("is a function of the spec and the seed of its port, as the records of the proxy tell", () => {
    expect(containerSeed(9200)).toBe("wirelab-container-9200");
    expect(containerPlan(9455)).toEqual(faultPlan(CONTAINER_SPEC, containerSeed(9455)));
  });
});

describe("the ports of the rung container", () => {
  it("reads a range of ports", () => {
    expect(portRange("ports", "9200-9203")).toEqual([9200, 9201, 9202, 9203]);
    expect(portRange("ports", "9200-9200")).toEqual([9200]);
    expect(portOf("port", "9101")).toBe(9101);
  });

  it("pairs each port of the proxy with one port of a peer, at the same place of the two ranges", () => {
    expect(portPairs("proxy", "9200-9202", "peer", "9600-9602")).toEqual([
      { proxy: 9200, peer: 9600 },
      { proxy: 9201, peer: 9601 },
      { proxy: 9202, peer: 9602 },
    ]);
    // The ranges of the workflows: 256 pairs, and no port of a peer has two ports of the proxy.
    const pairs = portPairs("proxy", "9200-9455", "peer", "9600-9855");
    expect(pairs).toHaveLength(256);
    expect(new Set(pairs.map((one) => one.peer)).size).toBe(256);
    expect(new Set(pairs.map((one) => one.proxy)).size).toBe(256);
  });

  it("refuses two ranges that make no pairs", () => {
    expect(() => portPairs("proxy", "9200-9202", "peer", "9600-9601")).toThrow(/proxy is "9200-9202" and peer is "9600-9601".*same count of ports/);
    expect(() => portPairs("proxy", "9200-9202", "peer", "9202-9204")).toThrow(/No port is in the two ranges/);
    expect(() => portPairs("proxy", "9200-9202", "peer", "9101")).toThrow(/peer is "9101".*range of ports/);
  });

  it("refuses a text that is not a range of ports", () => {
    expect(() => portRange("ports", "9200")).toThrow(/range of ports/);
    expect(() => portRange("ports", "9203-9200")).toThrow(/first port/);
    expect(() => portRange("ports", "0-2")).toThrow(/whole number/);
    expect(() => portOf("port", "65536")).toThrow(/whole number/);
  });
});
