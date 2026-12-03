/** Each range target of the rig. The probe of C025 gets this list, and it makes each call of each case of each target. */
import { hlsIvTarget } from "./range-hls-js.ts";
import { msgpackrRangeTarget } from "./range-msgpackr.ts";
import type { ValueTarget } from "./target.ts";

/** Each range target of the rig: one for each package with a public finding of C025 and a call in the process. */
export const rangeTargets: readonly ValueTarget[] = [msgpackrRangeTarget, hlsIvTarget];
