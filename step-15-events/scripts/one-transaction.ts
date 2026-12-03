// A check for the SQL that "npm run db:query" is given.
//
// That script wraps what you type in a transaction and undoes it at the end.
// A statement that ends the transaction itself would break that promise:
// after a COMMIT, or even a ROLLBACK, everything that follows runs on its own
// and stays. So such a statement is found here, before anything is sent.

/** The statements that start, end or split a transaction. */
const TRANSACTION_CONTROL =
  /^(begin|start\s+transaction|commit|end|rollback|abort|savepoint|release|prepare\s+transaction)\b/i;

/**
 * Returns the first statement in the SQL that controls the transaction, or
 * null when there is none.
 *
 * Text inside quotes and comments is set aside first, so a ";" or the word
 * "commit" inside a name or a value does not count. "END" only counts at the
 * start of a statement, where it means COMMIT. At the end of a CASE it is fine.
 */
export function transactionControlIn(sql: string): string | null {
  const bare = sql
    .replace(/--[^\n]*/g, " ") // a comment to the end of the line
    .replace(/\/\*[\s\S]*?\*\//g, " ") // a comment between /* and */
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''") // text between $$ and $$, as in a DO block
    .replace(/'(?:[^']|'')*'/g, "''") // a value in single quotes
    .replace(/"(?:[^"]|"")*"/g, '""'); // a name in double quotes

  for (const statement of bare.split(";")) {
    const found = TRANSACTION_CONTROL.exec(statement.trim());
    if (found?.[1]) return found[1].replace(/\s+/g, " ").toUpperCase();
  }
  return null;
}
