// The sweeps of C016 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyLateTargets } from "../targets/amplify-realtime.ts";
import { lateCallTargets } from "../targets/call-life-sweeps.ts";
import { lateMessageTargets } from "../targets/life-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C016", "late-message", lateMessageTargets);
describeSweep("C016", "amplify-late", amplifyLateTargets);
describeSweep("C016", "late-call", lateCallTargets);
