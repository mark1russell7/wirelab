/**
 * The probe of C008: malformed bytes, a network failure or a failed hook give an error event or a rejected call. Nothing
 * reaches `uncaughtException` or `unhandledRejection`. The probe starts each case in a new worker, which records each
 * escape.
 */
import type { Verdict } from "../outcome.ts";
import { runScenario } from "../scenario-run.ts";
import type { ScenarioReport } from "../scenario-worker.ts";
import type { EscapeCase, EscapeTarget } from "../targets/target.ts";
import { caseProblems, replyLine } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C008";

/** The time in ms that a worker waits after its scenario for late escapes. */
const SETTLE_MS = 300;

/** The parts of a report that the oracle of C008 reads. */
type EscapeReport = Pick<ScenarioReport, "escapes" | "outcome" | "fault">;

/** This function is the oracle of C008: no escape, and the scenario reached its documented outcome. */
export function escapeVerdict(report: EscapeReport): Verdict {
  if (report.fault !== undefined || report.outcome === undefined) return "inconclusive";
  return report.escapes.length === 0 && report.outcome.settled ? "pass" : "fail";
}

/** This function gives the text of a report. */
export function reportText(report: EscapeReport): string {
  if (report.fault !== undefined) return report.fault;
  const escapes = report.escapes.length === 0 ? "no escape" : report.escapes.join(" | ");
  return `${report.outcome?.settled === true ? "settled" : "not settled"} (${report.outcome?.outcome ?? "no outcome"}), ${escapes}`;
}

/** This function starts one scenario in a new worker and gives its report. A fault of the worker is a fault of the rig. */
export async function runInWorker(target: EscapeTarget, one: EscapeCase): Promise<ScenarioReport> {
  return (await runScenario(target.module, one.scenario, { cell: { class: CLASS_ID, line: replyLine({ target: target.id, detail: one.detail }) }, settleMs: SETTLE_MS })).report;
}

/** The result of one case. */
export interface EscapeResult {
  readonly class: string;
  readonly target: string;
  readonly package: string;
  readonly version: string;
  readonly detail: string;
  readonly control: boolean;
  readonly expected: string;
  readonly verdict: Verdict;
  readonly outcome: string;
}

/** This function gives each problem of the cases of `targets`: a value outside the catalog. */
export function escapeCaseProblems(targets: readonly EscapeTarget[]): string[] {
  const cases = targets.flatMap((target) =>
    target.cases.map((one) => ({ class: CLASS_ID, target: target.id, dims: { input: one.input, phase: one.phase, transport: one.transport } })),
  );
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/**
 * The finding of each case that fails on the version of the rig, by the line of the case. In F0072, pusher-js keeps the
 * `TypeError` inside, so no escape comes. The case fails because the client gives no event and stays `connecting`.
 * F0258 is the same kind of fail: the client loses the error, gives no event and stays `opening`.
 */
export const KNOWN_ESCAPES: Readonly<Record<string, string>> = {
  "realtime-js/socket | a binary frame of kind 9, which the client does not know": "F0022",
  "engine.io-client/handshake | an open packet that is not JSON": "F0029",
  "engine.io-client/handshake | an open packet with the JSON value null": "F0029",
  "engine.io-client/handshake | a poll response whose body stops before its length": "F0026",
  "engine.io-client/webtransport | a WebTransport constructor that throws on its URL": "F0258",
  "engine.io-client/webtransport | a WebTransport session to a port with no HTTP/3 peer": "F0027",
  "engine.io-client/webtransport-streams | a session that the peer refuses": "F0027",
  "engine.io-client/webtransport-streams | a session that ends before the client has its stream": "F0027",
  "engine.io-client/webtransport-streams | a stream that the peer stops before the open packet": "F0027",
  "engine.io-client/webtransport-streams | a message on a stream that the peer stopped": "F0027",
  "pusher-js/socket | a pusher:error with the code null": "F0072",
  "pusher-js/socket | a presence channel_data that is not JSON": "F0076",
  "partysocket/url-provider | a URL provider that rejects with undefined": "F0040",
  "partysocket/url-provider | a URL provider that rejects with null": "F0040",
  "viem/ipc | a reply of eth_chainId that is JSON with no value": "F0151",
  "realtime-js/socket | a text frame that is not JSON": "F0236",
  "ethers/websocket | a frame that is not JSON": "F0135",
  "ethers/websocket | an eth_subscription message with no params": "F0135",
  "tus-js-client/url-storage | an upload that starts with a creation request, and a URL storage that rejects": "F0191",
  "tus-js-client/url-storage | an upload that starts with a resume of a known URL, and a URL storage that rejects": "F0191",
  "tus-js-client/url-storage | an upload that starts with two partial uploads, and a URL storage that rejects": "F0191",
  "connect-web/stream-call | a Connect stream call that gets HTTP 503 before the first read": "F0259",
  "connect-web/stream-call | a Connect stream call that gets no response before the first read": "F0259",
  "connect-web/stream-call | a gRPC-web stream call that gets HTTP 503 before the first read": "F0259",
  "connect-web/stream-call | a gRPC-web stream call that gets no response before the first read": "F0259",
};

/**
 * The tracker item of each new instance that the probe found, by the line of the case. The gate of the catalog accepts
 * its finding only when the probe is proven, so the item adds the finding with the arms.
 */
export const PENDING_ESCAPES: Readonly<Record<string, string>> = {};

/** This function gives one line for a case or a result: the target and the detail. */
export const escapeLine = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownEscapeFails(targets: readonly EscapeTarget[]): string[] {
  return targets
    .flatMap((target) => target.cases.map((one) => escapeLine({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN_ESCAPES[one] !== undefined || PENDING_ESCAPES[one] !== undefined);
}

/** This function gives each result of `results` that is not a verdict of the target: a fault of the rig, or a control that fails. */
export function escapeRigProblems(results: readonly EscapeResult[]): string[] {
  return results.filter((one) => one.verdict === "inconclusive" || (one.control && one.verdict !== "pass")).map((one) => `${escapeLine(one)}: ${one.outcome}`);
}

/** This function gives the line of each fail of `results`. */
export const escapeFailLines = (results: readonly EscapeResult[]): string[] => results.filter((one) => one.verdict === "fail").map(escapeLine);

/** This function starts each case of each target, one case at a time, and gives each result. */
export async function runEscapeProbe(targets: readonly EscapeTarget[]): Promise<EscapeResult[]> {
  const results: EscapeResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const report = await runInWorker(target, one);
      results.push({
        class: CLASS_ID,
        target: target.id,
        package: target.package,
        version: target.version,
        detail: one.detail,
        control: one.control === true,
        expected: "settled, no escape",
        verdict: escapeVerdict(report),
        outcome: reportText(report),
      });
    }
  }
  return results;
}
