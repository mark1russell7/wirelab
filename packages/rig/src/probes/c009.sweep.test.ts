// The sweeps of C009 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { thrownFunctionTargets } from "../targets/app-functions.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C009", "thrown-function", thrownFunctionTargets);
