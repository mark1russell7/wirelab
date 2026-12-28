// The sweeps of C023 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { missingStateTargets } from "../targets/frame-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C023", "missing-state", missingStateTargets);
