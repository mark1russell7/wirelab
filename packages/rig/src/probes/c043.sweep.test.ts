// The sweeps of C043 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyFalsyTargets } from "../targets/amplify-realtime.ts";
import { falsyOptionTargets } from "../targets/falsy-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C043", "amplify-falsy", amplifyFalsyTargets);
describeSweep("C043", "falsy-option", falsyOptionTargets);
