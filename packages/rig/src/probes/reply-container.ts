/**
 * The shared parts of the container arms of the reply probes. A container arm sends the cases of its probe through the
 * fault proxy and expects the known fails of the probe module.
 */
import { replyLine, type ReplyResult } from "./replies.ts";

/** This function gives each result of `results` that is not a verdict of the target: a control that fails, or a timeout. */
export function replyRigProblems(results: readonly ReplyResult[]): string[] {
  return results.filter((one) => (one.control && one.verdict !== "pass") || one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`);
}
