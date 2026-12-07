/**
 * The fault plan of the rung `container`. The proxy in the container applies it to the replies of the scripted peer.
 * The plan has only `split` and `delay`. These faults keep each byte and the order of the bytes. Thus the verdict of
 * an oracle stays the verdict of the bytes that the probe sends, and the probe keeps its expectations at each rung.
 */
import { faultPlan, type FaultPlan, type FaultSpec } from "@mark1russell7/rigor-chaos";

/** The kinds of fault that the plan of the rung `container` can have. */
export const CONTAINER_FAULT_KINDS = ["split", "delay"] as const;

/**
 * The spec of the plan of one port of the proxy. Frame 0 of a reply is its head, and frame 1 is the first read of its
 * body. So each split cuts the head or the body into writes, with a short gap between two writes.
 */
export const CONTAINER_SPEC: FaultSpec = {
  connections: 256,
  perConnection: 2,
  kinds: { split: 3, delay: 1 },
  within: { frame: 2 },
  directions: ["down"],
  ranges: { splitPieces: [2, 6], splitGapMs: [0, 3], delayMs: [1, 10], delayForMs: [5, 50] },
};

/** This function gives the seed of the plan of the proxy on `port`. */
export function containerSeed(port: number): string {
  return `wirelab-container-${String(port)}`;
}

/** This function gives the plan of the proxy on `port`. The seed comes from the port, so a run applies the same faults again. */
export function containerPlan(port: number): FaultPlan {
  return faultPlan(CONTAINER_SPEC, containerSeed(port));
}
