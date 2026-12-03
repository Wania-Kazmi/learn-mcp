// Which release this code is (step 18, see RELEASES.md).
//
// The server tells every chat app its name and this number when it connects,
// so the number says which release answered, in a client and after a
// rollback. Raise it with every release to production, write in CHANGELOG.md
// what changed, and keep package.json's "version" the same: a test checks
// that the three agree.
//
// The first number is the bootcamp step; the second goes up with a change a
// client would notice (a new tool, a changed description or screen); the
// third with a fix only.
export const RELEASE = "21.0.0";
