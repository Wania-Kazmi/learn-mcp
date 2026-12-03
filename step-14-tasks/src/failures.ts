// What happens when a tool's work fails.
//
// Two rules:
//
//   1. The model is told what happened, the likely cause and what to do next.
//      It is never shown SQL, a database error or an address, which could
//      leak how the database is set up, or a row of somebody's data.
//
//   2. The log gets the company, the tool and the kind of failure. Never a
//      row, never SQL, never a connection string. A database error often
//      quotes the row that broke a rule ("Key (org_id, email)=(...) already
//      exists"), so its message is not written down at all.


/**
 * The message when the database did not answer: what happened, the likely
 * cause, and what to do next.
 */
export const DID_NOT_ANSWER =
  "The sales database did not answer in time. It may be waking up after a quiet spell, or busy. Try again in a few seconds.";

/** The message when the database answered, but with an error. That is a fault on the server's side, not in what was asked. */
export const COULD_NOT_ANSWER =
  "The sales database could not answer this. It is a fault on the server's side, not in what you sent. Try once more, and if it fails again, tell the user it did not work.";

/**
 * A fault in this project's own code or data, as opposed to a database that
 * was slow or out of reach. Trying again a few seconds later will not help,
 * so the model must not be told that it might.
 */
export class ServerFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerFault";
  }
}

/**
 * The work was done, but the database did not confirm that it was saved: the
 * answer to COMMIT never came back. This is rare, and the caller must be told
 * the truth: the change may or may not be there.
 *
 * It is defined here, beside didNotAnswer, because the two are easy to
 * confuse and must never be: "did not answer" means nothing was changed, and
 * this means something may have been.
 */
export class SaveNotConfirmed extends Error {
  constructor() {
    super("The database did not confirm that the change was saved.");
    this.name = "SaveNotConfirmed";
  }
}

/**
 * True when the database was too slow or could not be reached, as opposed to
 * answering with an error. Postgres gives every error a five-character code:
 * 57014 is "stopped, it took too long", and codes that start with 08, 53 or
 * 57P are about the connection or a database that is not ready. A failure
 * with no code at all never reached the database, unless it is a fault of
 * this project's own.
 *
 * A save that could not be confirmed is NOT "did not answer": the statements
 * did reach the database, and the change may be there. A tool that answered
 * "nothing was changed, try again" for it could record an order twice.
 */
export function didNotAnswer(error: unknown): boolean {
  if (error instanceof ServerFault || error instanceof SaveNotConfirmed) return false;
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code !== "string" || !/^[0-9A-Z]{5}$/.test(code)) return true;
  return code === "57014" || code.startsWith("08") || code.startsWith("53") || code.startsWith("57P");
}

/**
 * The parts of an error that are safe to log: its kind, and for a database
 * error the standard code and the name of the rule or table involved. Names
 * of tables and rules are part of the design, not of anybody's data.
 */
export function safeToLog(error: unknown): Record<string, string> {
  const details: Record<string, string> = {};
  if (typeof error !== "object" || error === null) return details;

  const { name, code, constraint, table } = error as Record<string, unknown>;
  if (typeof name === "string") details.kind = name;
  // A Postgres error code is five letters and digits, such as 23505.
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) details.code = code;
  if (typeof constraint === "string") details.rule = constraint;
  if (typeof table === "string") details.table = table;
  return details;
}
