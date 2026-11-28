// The notes store. Every read and write of a note goes through this file, so
// the tools never touch KV directly and the key format lives in one place.
//
// Every function takes the caller first. A note's key starts with the caller's
// company and user id, so a user can only ever reach their own notes: another
// user's note is under a key this code never builds for them.

// `env` holds this Worker's bindings (see wrangler.jsonc). It is the same for
// every request, so importing it at module level keeps no request data.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { type Caller, userKeyPrefix } from "./caller";

/** The ways a sales rep can be in contact with an account. */
export const NOTE_KINDS = ["call", "meeting", "email", "visit", "other"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** A note id looks like "note_8234567890123a1b2c3". */
export const NOTE_ID_PATTERN = /^note_[0-9]{13}[0-9a-f]{6}$/;

/**
 * The shape of a full note. The TypeScript type below is derived from this
 * schema, and the tools use the same schema to describe their output, so the
 * shape is written down only once.
 */
export const noteSchema = z.object({
  id: z.string().describe("The note's id. get_note and delete_note take it."),
  account: z.string().describe("The customer or account the note is about."),
  kind: z.enum(NOTE_KINDS).describe("How the contact happened."),
  body: z.string().describe("The full text of the note."),
  createdAt: z.string().describe("When the note was saved, in UTC (ISO 8601)."),
});
export type Note = z.infer<typeof noteSchema>;

/** The short version of a note that a list returns: no body, only its first words. */
export const noteSummarySchema = noteSchema.omit({ body: true }).extend({
  preview: z.string().describe("The first words of the note. get_note returns the full text."),
});
export type NoteSummary = z.infer<typeof noteSummarySchema>;

/** Kept in KV metadata beside each note, so listing notes needs no extra reads. */
type NoteMetadata = Omit<NoteSummary, "id">;

const PREVIEW_LENGTH = 80;
// Larger than any timestamp we will see: this is the year 2286 in milliseconds.
const MAX_TIME = 9_999_999_999_999;

/** The start of all of one user's note keys: org:<orgId>:user:<userId>:note: */
function notesPrefix(owner: Caller): string {
  return `${userKeyPrefix(owner)}note:`;
}

function noteKey(owner: Caller, id: string): string {
  return `${notesPrefix(owner)}${id}`;
}

/**
 * Makes an id that sorts newest first.
 *
 * KV lists keys in alphabetical order. The id starts with a number that gets
 * smaller as time passes, so a newer note always comes before an older one.
 * Six random characters keep two notes saved in the same millisecond apart.
 */
function newNoteId(now: number): string {
  const newestFirst = String(MAX_TIME - now).padStart(13, "0");
  const randomBytes = crypto.getRandomValues(new Uint8Array(3));
  const suffix = Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `note_${newestFirst}${suffix}`;
}

function previewOf(body: string): string {
  return body.length <= PREVIEW_LENGTH ? body : `${body.slice(0, PREVIEW_LENGTH - 1)}…`;
}

export async function createNote(
  owner: Caller,
  input: { account: string; kind: NoteKind; body: string },
): Promise<Note> {
  const now = Date.now();
  const note: Note = {
    id: newNoteId(now),
    account: input.account,
    kind: input.kind,
    body: input.body,
    createdAt: new Date(now).toISOString(),
  };
  const metadata: NoteMetadata = {
    account: note.account,
    kind: note.kind,
    createdAt: note.createdAt,
    preview: previewOf(note.body),
  };
  await env.NOTES.put(noteKey(owner, note.id), JSON.stringify(note), { metadata });
  return note;
}

/**
 * Thrown when a stored value is not a valid note, for example after someone
 * edited it by hand in the Cloudflare dashboard.
 */
export class DamagedNoteError extends Error {
  constructor(readonly id: string) {
    super(`The stored value for ${id} is not a valid note`);
  }
}

/**
 * Returns the note, or null when the caller has no note with that id.
 *
 * Another user's note id gives null too, exactly like an id that does not
 * exist, so nobody can find out which ids other people have.
 *
 * What comes back from storage is checked against the note schema before it is
 * used. Stored data can be wrong, and a wrong shape would otherwise crash the
 * tool with a JavaScript error that means nothing to the model.
 */
export async function getNote(owner: Caller, id: string): Promise<Note | null> {
  const stored = await env.NOTES.get(noteKey(owner, id));
  if (stored === null) return null;

  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    throw new DamagedNoteError(id);
  }
  const parsed = noteSchema.safeParse(value);
  if (!parsed.success) throw new DamagedNoteError(id);
  return parsed.data;
}

/** Returns one page of the caller's note summaries, newest first, and a cursor when more remain. */
export async function listNotes(
  owner: Caller,
  options: { limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  // KV only returns keys that start with this prefix, so the list can hold
  // nothing but this user's notes in this company.
  const prefix = notesPrefix(owner);
  const page = await env.NOTES.list<NoteMetadata>({
    prefix,
    limit: options.limit,
    cursor: options.cursor,
  });

  const notes: NoteSummary[] = [];
  for (const key of page.keys) {
    // KV was asked for this prefix only. Checking again here means the list
    // stays private whatever KV does with an odd cursor.
    if (!key.name.startsWith(prefix)) continue;

    const id = key.name.slice(prefix.length);
    const summary = noteSummarySchema.safeParse({ id, ...key.metadata });
    if (summary.success) {
      notes.push(summary.data);
    } else {
      // A damaged entry is left out of the list instead of breaking the whole page.
      console.warn(`Skipped ${key.name}: its stored summary is not valid`);
    }
  }
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

/** Deletes one of the caller's notes. Returns false when they have no note with that id. */
export async function deleteNote(owner: Caller, id: string): Promise<boolean> {
  const key = noteKey(owner, id);
  // KV's delete succeeds even when the key is missing. Checking first lets the
  // tool tell the model that the id was wrong.
  if ((await env.NOTES.get(key)) === null) return false;
  await env.NOTES.delete(key);
  return true;
}
