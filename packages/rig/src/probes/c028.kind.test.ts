/**
 * The arm of the probe of C028 at the rung `kind`. The probe, its controls and its known fails are the ones of the file
 * `c028.container.test.ts`. The start of the rung sets the route through the cluster (`src/kind/start-cluster.ts`).
 */
import { holdKindArm } from "../kind/arm.test-kit.ts";
import "./c028.container.test.ts";

holdKindArm("C028");
