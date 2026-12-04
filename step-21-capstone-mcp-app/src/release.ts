// Which release this code is (see RELEASES.md).
//
// The server tells every chat app its name and this number when it connects,
// so the number says which release answered, in a client and after a
// rollback. Raise it with every release to production, write in CHANGELOG.md
// what changed, and keep package.json's "version" the same: a test checks
// that the three agree.
//
// The first number goes up with a change a client would have to adapt to (a
// tool renamed or removed, an answer's shape changed); the second with
// something new that breaks nothing (a new tool, a new screen); the third
// with a fix only.
export const RELEASE = "1.0.0";
