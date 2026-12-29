/**
 * One door (dovre#473): a pack imports core as dovre/pack.ts, and dovre/pack-testing.ts in its
 * tests. Any other dovre/… path is a reach-in into core's internals, and since Pack API 2.0
 * (dovre#484) there are none left: a new one fails here. A pack on Dovre 2.0's contract
 * (packs/<id>/dovre2.ts) has a door of its own, dovre/canary/sdk.ts, and sdk-testing.ts in its
 * tests. assertDoors doesn't know those yet, so they're counted below: one each per such pack.
 */
import { join } from "node:path";
import { test } from "node:test";
import { assertDoors } from "dovre/pack-testing.ts";

const ON_2 = ["duckdb", "http", "jira", "otel-sink"];

test("packs import core only through its SDK", () => {
  assertDoors(join(import.meta.dirname, "..", "packs"), { "dovre/canary/sdk-testing.ts": ON_2.length, "dovre/canary/sdk.ts": ON_2.length });
});
