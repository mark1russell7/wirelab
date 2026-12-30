/**
 * The setup of each test process of the rung `fabric`. It gives the process the route of its lane before the arm reads
 * the environment. The processes that the arm starts get the same environment, so they are on the same lane.
 *
 * It also adds one line to the file of the arms of the lane: the class, and the count of the connections before it.
 * Thus `arms.ts` finds the connections of each class in the records of the proxy.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { ARMS_FILE, classOfArm, recordsIn } from "./arms.ts";
import { laneOf } from "./lanes.ts";

const lane = laneOf(process.env);
Object.assign(process.env, lane);
const id = classOfArm(expect.getState().testPath ?? "");
if (id === undefined) throw new Error(`The rung fabric has no arm for the test file ${expect.getState().testPath ?? "(none)"}.`);
mkdirSync(lane.RIG_PROXY_RECORDS, { recursive: true });
appendFileSync(join(lane.RIG_PROXY_RECORDS, ARMS_FILE), `${JSON.stringify({ class: id, before: recordsIn(lane.RIG_PROXY_RECORDS, "connections.jsonl").length })}\n`);
