// The sweeps of C010 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyThrowTargets } from "../targets/amplify-realtime.ts";
import { throwingCallbackTargets } from "../targets/call-life-sweeps.ts";
import { throwingListenerTargets } from "../targets/life-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C010", "throwing-listener", throwingListenerTargets);
describeSweep("C010", "amplify-throw", amplifyThrowTargets);
describeSweep("C010", "throwing-callback", throwingCallbackTargets);
