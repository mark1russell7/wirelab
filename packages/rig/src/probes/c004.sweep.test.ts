// The sweeps of C004 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyTimerTargets } from "../targets/amplify-realtime.ts";
import { callTimerTargets } from "../targets/call-life-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C004", "amplify-timer", amplifyTimerTargets, { lanes: 1 });
describeSweep("C004", "call-timer", callTimerTargets, { lanes: 1 });
