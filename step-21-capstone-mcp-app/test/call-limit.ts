// Whether the tests of a file run with the limit on all of a person's calls.
//
// The real server lets one person spend 120 units a minute on calls to /mcp
// (see src/call-limit.ts). Many test files make far more calls than that as
// one user within a few seconds. For them the limit is out of the way:
// test/setup.ts answers "this call may go ahead" without asking Cloudflare's
// rate limiter.
//
// The file that tests the limit itself turns it on. From then on every call
// is counted by the real code and the real binding.

export const callLimit = { on: false };

/** Runs the rest of this test file with the real limit. */
export function withTheRealCallLimit(): void {
  callLimit.on = true;
}
