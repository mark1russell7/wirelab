// The sweeps of C006 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyListenerTargets } from "../targets/amplify-realtime.ts";
import { callListenerTargets } from "../targets/call-life-sweeps.ts";
import { keptListenerTargets } from "../targets/life-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C006", "kept-listener", keptListenerTargets);
describeSweep("C006", "amplify-listener", amplifyListenerTargets);
describeSweep("C006", "call-listener", callListenerTargets);
