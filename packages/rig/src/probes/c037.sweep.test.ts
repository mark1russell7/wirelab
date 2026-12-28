// The sweeps of C037 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { jsonEscapeTargets } from "../targets/echo-sweeps.ts";
import { escapeTargets } from "../targets/form-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C037", "json-escape", jsonEscapeTargets);
describeSweep("C037", "escape", escapeTargets);
