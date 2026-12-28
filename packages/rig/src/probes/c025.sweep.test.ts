// The sweeps of C025 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { fieldRangeTargets } from "../targets/codec-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C025", "field-range", fieldRangeTargets);
