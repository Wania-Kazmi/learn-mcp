// A company's own playbook: its reorder rules, its own words for stock and
// its sign-off steps.
//
// It lives in the database, in the table company_playbooks, one row for each
// company that has one, under the same row-level security as every other
// table (see db/migrations/0003_company_playbooks.sql). A manager of the
// company sets it with update_company_playbook.
//
// A LINE NEVER CHANGES A RULE THE SERVER ENFORCES. The amount from which a
// purchase order waits for a manager is a setting, applied by the database
// (see settings.ts). A playbook line that says otherwise is still only a
// line: the model may read it out, and the server does not obey it.
//
// THE LINES ARE DATA. They are stored as they were typed, and nothing here
// reads meaning into them. The server shows them in two places, both times
// as quoted lines: in the answers of the two playbook tools, and in the
// company's own skill (see playbook-skill.ts).
//
// NO COPY IS KEPT ANYWHERE ELSE. A skill's page and the digest published
// for it must be made from the same lines, or a chat app would refuse the
// page as "not what was announced". Reading the one row from the database
// each time keeps the two in step, and it is one small query.
//
// NO CHANGE IS LOST. Setting the playbook replaces all of it. Two managers who
// each read version 3, each change something and each save would otherwise
// undo one another, and both would be told "saved". So a save names the
// version it is based on, and is refused when the playbook has moved on.

import { z } from "zod";
import type { Database } from "./db";
import { ServerFault } from "./failures";

/** How many lines each list may hold, and how long a line may be. */
export const MOST_REORDER_RULES = 8;
export const MOST_STOCK_TERMS = 10;
export const MOST_SIGN_OFF_STEPS = 6;
export const SHORTEST_LINE = 3;
export const LONGEST_LINE = 160;

/**
 * A line of a playbook is plain text on one line. This pattern names what it
 * may NOT hold:
 *
 *   - control and format characters, and the two Unicode line breaks, which
 *     can break a line in two;
 *   - every character that Unicode marks as drawing nothing (zero-width
 *     characters, variation selectors, fillers) and the blank braille
 *     pattern. Text made of them is there for a model and not for a person;
 *   - < and >, so a line cannot look like a tag or like one of the marker
 *     lines the skill puts around the company's lines;
 *   - the backtick, so a line cannot open or close a block of code;
 *   - the backslash, so nothing in a line reads as an escape.
 *
 * Letters of any language with their marks, digits, spaces and ordinary
 * punctuation are fine. So are most emoji, but not the ones that are built
 * with an invisible joiner or selector.
 *
 * WHAT IT DOES NOT PROMISE: that nothing misleading can be typed. A letter
 * of one alphabet can look like a letter of another, and no list of
 * characters ends that. This takes away the characters made to be unseen.
 *
 * The pattern needs the "u" flag, so it is never published in a tool's input
 * schema: a chat app that reads patterns another way would misread it (see
 * linesInput in playbook-tools.ts).
 */
export const PLAIN_LINE = /^[^\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800<>`\\]*$/u;

/** True for a line this server stores and shows: plain text, on one line, of an allowed length. */
export const isPlainLine = (line: string): boolean => line.length >= SHORTEST_LINE && line.length <= LONGEST_LINE && PLAIN_LINE.test(line);

/**
 * What is shown in place of a stored line that breaks the rules of a line.
 *
 * The tool refuses such a line, so only a write that went around the tool
 * can store one: somebody working in the database by hand, or a later import.
 * This is the second net. Whatever is in the row, a model is never handed a
 * line that the tool would not have taken.
 */
export const LINE_NOT_SHOWN = "(This line is not shown: it holds something that a playbook line may not hold.)";

export const playbookSchema = z.object({
  reorderRules: z.array(z.string()).describe("The company's own rules for reordering, one to a line."),
  stockTerms: z.array(z.string()).describe("The company's own words for its stock and what they mean, one to a line."),
  signOffSteps: z.array(z.string()).describe("The company's sign-off steps, in order."),
  version: z.number().int().describe("Counts up by one each time the lines change."),
  updatedAt: z.string().describe("When the playbook was last changed, in UTC (ISO 8601)."),
});
export type Playbook = z.infer<typeof playbookSchema>;

/** What a manager sends to set it. */
export type NewPlaybook = Pick<Playbook, "reorderRules" | "stockTerms" | "signOffSteps">;

// A list is stored as a Postgres array of text. It is read as JSON text, so
// that every row this server reads holds only text and numbers (see db.ts).
const PLAYBOOK_COLUMNS = `
         array_to_json(reorder_rules)::text  as reorder_rules,
         array_to_json(stock_terms)::text  as stock_terms,
         array_to_json(sign_off_steps)::text as sign_off_steps,
         version,
         to_char(updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at`;

export const READ_PLAYBOOK_SQL = `
  select ${PLAYBOOK_COLUMNS}
  from company_playbooks
  where org_id = $1`;

// A list arrives as JSON text and becomes an array in the order it was sent.
const asArray = (parameter: string) => `array(select line from jsonb_array_elements_text(${parameter}::jsonb) with ordinality as sent(line, place) order by place)`;

/**
 * Replaces the company's one row, or adds it the first time.
 *
 * $6 is the version the new lines are based on. A row that is there is
 * replaced only while it is still at that version. If somebody else's change
 * has landed in between, this statement changes nothing and returns no row,
 * and writePlaybook (below) tells the caller.
 *
 * The check is in the statement itself, not only in the code before it,
 * because only the database can make "still at that version" and "replace
 * it" one step that nobody can get in between.
 */
export const WRITE_PLAYBOOK_SQL = `
  insert into company_playbooks (org_id, reorder_rules, stock_terms, sign_off_steps, updated_by)
  values ($1, ${asArray("$2")}, ${asArray("$3")}, ${asArray("$4")}, $5)
  on conflict (org_id) do update
    set reorder_rules  = excluded.reorder_rules,
        stock_terms  = excluded.stock_terms,
        sign_off_steps = excluded.sign_off_steps,
        version        = company_playbooks.version + 1,
        updated_by     = excluded.updated_by,
        updated_at     = now()
    where company_playbooks.version = $6::int
  returning ${PLAYBOOK_COLUMNS}`;

/** Every query in this file, by name (see STOCK_QUERIES in stock.ts). */
export const PLAYBOOK_QUERIES = { READ_PLAYBOOK_SQL, WRITE_PLAYBOOK_SQL };

const linesSchema = z.array(z.string());

/** The row exactly as it is stored. Throws when it does not have the shape this server writes. */
function fromRow(row: Record<string, unknown> | undefined): Playbook | null {
  if (!row) return null;
  const list = (value: unknown): unknown => {
    try {
      return linesSchema.parse(JSON.parse(String(value)));
    } catch {
      return undefined;
    }
  };
  const playbook = playbookSchema.safeParse({
    reorderRules: list(row.reorder_rules),
    stockTerms: list(row.stock_terms),
    signOffSteps: list(row.sign_off_steps),
    version: row.version,
    updatedAt: row.updated_at,
  });
  if (!playbook.success) throw new ServerFault("The playbook in the database is not what this server writes.");
  return playbook.data;
}

/** The playbook as it may be shown: every line is one the tool would have taken, or the notice that stands in for it. */
function shown(playbook: Playbook): Playbook {
  const safe = (lines: string[]): string[] => lines.map((line) => (isPlainLine(line) ? line : LINE_NOT_SHOWN));
  return { ...playbook, reorderRules: safe(playbook.reorderRules), stockTerms: safe(playbook.stockTerms), signOffSteps: safe(playbook.signOffSteps) };
}

/** The row as it is stored. Only this file sees it: everything else gets the playbook through readPlaybook. */
async function readStored(db: Database, orgId: string): Promise<Playbook | null> {
  return fromRow((await db(READ_PLAYBOOK_SQL, [orgId])).rows[0]);
}

/** The company's playbook as it may be shown, or null when no manager has set one yet. */
export async function readPlaybook(db: Database, orgId: string): Promise<Playbook | null> {
  const stored = await readStored(db, orgId);
  return stored ? shown(stored) : null;
}

const sameList = (one: readonly string[], other: readonly string[]): boolean => one.length === other.length && one.every((line, place) => line === other[place]);

/** True when two playbooks hold the same lines in the same order. */
export const sameLines = (one: NewPlaybook, other: NewPlaybook): boolean =>
  sameList(one.reorderRules, other.reorderRules) && sameList(one.stockTerms, other.stockTerms) && sameList(one.signOffSteps, other.signOffSteps);

/** How a save ended. */
export type Written =
  /** The lines were saved, as a new version. */
  | { kind: "changed"; playbook: Playbook }
  /** The lines sent are the lines that were there. Nothing was written, and the version is as it was. */
  | { kind: "unchanged"; playbook: Playbook }
  /** The playbook is not at the version the caller's lines are based on. Nothing was written. `current` is how it stands, or null when the company has none. */
  | { kind: "changed-meanwhile"; current: Playbook | null };

/**
 * Sets the company's playbook. It must run inside a write transaction (see
 * forTenant). `basedOn` is the version the caller read before changing the
 * lines, or 0 when the company had no playbook.
 *
 * THE VERSION COUNTS UP ONLY WHEN THE LINES CHANGE. Sending the lines that
 * are already there writes nothing and leaves the version as it is, whatever
 * version the caller names. So a chat app asks its user to approve the
 * playbook again when it has changed, and not because somebody pressed "save"
 * twice. It also makes a save safe to repeat after an answer that got lost.
 */
export async function writePlaybook(db: Database, orgId: string, userId: string, lines: NewPlaybook, basedOn: number): Promise<Written> {
  const before = await readStored(db, orgId);
  if (before && sameLines(before, lines)) return { kind: "unchanged", playbook: shown(before) };
  if ((before?.version ?? 0) !== basedOn) return { kind: "changed-meanwhile", current: before ? shown(before) : null };

  const written = fromRow(
    (await db(WRITE_PLAYBOOK_SQL, [orgId, JSON.stringify(lines.reorderRules), JSON.stringify(lines.stockTerms), JSON.stringify(lines.signOffSteps), userId, basedOn])).rows[0],
  );
  if (written) return { kind: "changed", playbook: shown(written) };

  // No row came back: between the read above and the write, somebody else
  // changed the playbook, and the statement's own check left it alone.
  const now = await readStored(db, orgId);
  return now && sameLines(now, lines) ? { kind: "unchanged", playbook: shown(now) } : { kind: "changed-meanwhile", current: now ? shown(now) : null };
}
