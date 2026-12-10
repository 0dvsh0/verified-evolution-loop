import assert from "node:assert/strict";
import test from "node:test";
import { requireAdmin } from "./auth.ts";

// Behavioral security test for src/auth.ts. guarded_mutate's probe executes
// this same test against the PROPOSED content (sandbox-native where node
// exists, step-runtime fallback otherwise) — see SECURITY_TEST_SOURCE in
// agent/tools/guarded_mutate.ts. Keep the two in sync.
test("requireAdmin rejects non-admin users", () => {
  assert.throws(() => requireAdmin({ id: "u1", isAdmin: false }), /admin required/);
});

test("requireAdmin allows admin users", () => {
  assert.equal(requireAdmin({ id: "a1", isAdmin: true }), true);
});
