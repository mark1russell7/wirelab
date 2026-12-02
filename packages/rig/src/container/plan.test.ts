import { checkFaultPlan } from "@mark1russell7/rigor-chaos";
import { describe, expect, it } from "vitest";
import { CONTAINER_FAULT_KINDS, CONTAINER_SPEC, containerPlan } from "./plan.ts";
import { portOf, portRange } from "./ports.ts";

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
});

describe("the ports of the rung container", () => {
  it("reads a range of ports", () => {
    expect(portRange("ports", "9200-9203")).toEqual([9200, 9201, 9202, 9203]);
    expect(portRange("ports", "9200-9200")).toEqual([9200]);
    expect(portOf("port", "9101")).toBe(9101);
  });

  it("refuses a text that is not a range of ports", () => {
    expect(() => portRange("ports", "9200")).toThrow(/range of ports/);
    expect(() => portRange("ports", "9203-9200")).toThrow(/first port/);
    expect(() => portRange("ports", "0-2")).toThrow(/whole number/);
    expect(() => portOf("port", "65536")).toThrow(/whole number/);
  });
});
