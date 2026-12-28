// The sweeps of C040 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { acceptFieldTargets } from "../targets/header-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C040", "accept-field", acceptFieldTargets);
