// The sweeps of C020 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { abiRegionTargets } from "../targets/frame-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C020", "abi-region", abiRegionTargets);
