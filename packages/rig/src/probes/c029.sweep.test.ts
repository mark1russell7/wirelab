// The sweeps of C029 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { reservedValueTargets } from "../targets/frame-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C029", "reserved-value", reservedValueTargets);
