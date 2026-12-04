// Whether the tests of a file run with the plan check of step 20.
//
// The real server checks each company's plan on every tool call, and counts
// its units of the month (see src/plan-check.ts). Every test company starts
// on Free, with 300 units a month and no bulk imports or sales reports, and
// many test files make far more calls than that, and start imports and
// reports. For them the check is out of the way: test/setup.ts lets every
// call go ahead, spends nothing and asks nothing about cost.
//
// The billing tests turn it on. From then on every call is checked by the
// real code, against the real database and the real Durable Object.

export const planCheck = { on: false };

/** Runs the rest of this test file with the real plan check. */
export function withTheRealPlanCheck(): void {
  planCheck.on = true;
}
