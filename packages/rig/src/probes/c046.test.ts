// The sweep of C046 over the clients of the rig. The reply cases of the class are in `replies.test.ts`.
import { stalledCallTargets } from "../targets/http-sweeps.ts";
import { CLASS_ID } from "./c046.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep(CLASS_ID, "stalled-calls", stalledCallTargets);
