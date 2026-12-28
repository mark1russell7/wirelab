// The sweep of C034 over the clients of the rig. The reply cases of the class are in `replies.test.ts`.
import { wireStatusTargets } from "../targets/status-sweeps.ts";
import { CLASS_ID } from "./c034.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep(CLASS_ID, "wire-status", wireStatusTargets);
