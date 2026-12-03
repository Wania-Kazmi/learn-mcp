// Whether the tests of a file run with the limit on calls that write.
//
// The real server lets one person make 20 such calls a minute (see
// src/write-limit.ts). Most test files make far more than that as one user
// within a few seconds, to try a tool in every way. For them the limit is
// out of the way: test/setup.ts answers "this call may go ahead" without
// asking the person's Durable Object.
//
// The files that test the limit itself turn it on. From then on every call
// is counted by the real code and the real object.

export const writeLimit = { on: false };

/** Runs the rest of this test file with the real limit. */
export function withTheRealWriteLimit(): void {
  writeLimit.on = true;
}
