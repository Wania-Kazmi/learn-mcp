// The four notes tools. Each definition has a name, a description the model
// reads to choose the tool, an input schema, an output schema, annotations
// that tell the client how risky the tool is, and a handler that does the work.
//
// No tool takes a user or a company as input. Each one works for the caller
// that the Worker's front door verified, and passes that caller to the store.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./caller";
import { describeNote, whenOf } from "./format";
import {
  DamagedNoteError,
  NOTE_ID_PATTERN,
  NOTE_KINDS,
  createNote,
  deleteNote,
  getNote,
  listNotes,
  noteSchema,
  noteSummarySchema,
} from "./notes";

// ---------------------------------------------------------------------------
// Input rules
//
// Every rule has its own message. When the model sends bad input, the message
// is what it reads, so each one says what a correct value looks like.
// ---------------------------------------------------------------------------

const NOTE_ID_HELP =
  'A note id looks like "note_8234567890123a1b2c3". list_notes shows the ids that exist.';

// One rule for note ids, shared by every tool that takes one.
const noteId = z
  .string({ error: `id is required. ${NOTE_ID_HELP}` })
  .regex(NOTE_ID_PATTERN, `That is not a note id. ${NOTE_ID_HELP}`)
  .describe("The id of the note, as returned by list_notes or create_note.");

const LIMIT_HELP = "limit must be a whole number from 1 to 50.";

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * A normal result has two parts: a short text a person can read, and the same
 * data in typed form (structuredContent) that a client can check and display.
 */
export function result(summary: string, data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: summary }], structuredContent: data };
}

/** An error result: it tells the model what went wrong and what to try next. */
export function errorResult(message: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function notFound(id: string): ToolResult {
  return errorResult(
    `Note ${id} was not found among your notes. Use list_notes to see the ids that exist. A note saved less than a minute ago can take a moment to appear.`,
  );
}

/**
 * Runs a tool's work and catches anything unexpected, such as KV not answering
 * or a stored note being damaged.
 *
 * Without this, the raw JavaScript error would go to the model, for example
 * "Cannot read properties of undefined". Here the model gets a plain message
 * that says what to do next, and the real cause goes to the logs for us.
 */
async function safely(ifStoreFails: string, work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work();
  } catch (error) {
    console.error("A notes tool failed:", error);
    if (error instanceof DamagedNoteError) {
      return errorResult(
        `Note ${error.id} exists, but its stored data is damaged and cannot be read. delete_note can remove it.`,
      );
    }
    return errorResult(ifStoreFails);
  }
}

// Annotations are hints for the client. Claude and ChatGPT use them to decide
// when to ask the user before running a tool. They are advice, not security:
// the server must still be safe if a client ignores them.
export const READS_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

/**
 * Registers the notes tools on a server. The factory calls this for every
 * request, with the caller that request was verified for.
 */
export function registerNoteTools(server: McpServer, caller: Caller): void {
  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new account note for the signed-in user, for example after a call, meeting or visit with a customer. Only that user can read it. Returns the saved note with its new id. get_note and delete_note take that id.",
      inputSchema: z.object({
        account: z
          .string({ error: "account is required: the customer or account name, as text." })
          .trim()
          .min(1, "account must not be empty")
          .max(80, "account must be 80 characters or fewer")
          .describe('The customer or account the note is about, for example "Karachi Foods".'),
        kind: z
          .enum(NOTE_KINDS, { error: `kind must be one of: ${NOTE_KINDS.join(", ")}.` })
          .default("other")
          .describe('How the contact happened. Use "other" when none of the choices fits.'),
        body: z
          .string({ error: "body is required: the text of the note." })
          .trim()
          .min(1, "body must not be empty")
          .max(2000, "body must be 2000 characters or fewer")
          .describe("What happened or what was agreed, in plain words."),
      }),
      outputSchema: noteSchema,
      // It writes, but it removes nothing. Calling it twice saves two notes,
      // so it is not idempotent.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ account, kind, body }) =>
      safely(
        "The note could not be saved because the notes store did not respond. Call list_notes to check whether it was saved before trying again, so it is not saved twice.",
        async () => {
          const note = await createNote(caller, { account, kind, body });
          return result(`Saved note ${note.id} for ${note.account}.`, note);
        },
      ),
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List the signed-in user's own account notes as short summaries, newest first: id, account, kind, date and the first words of each note. Use it to see recent notes or to find the id of a note. It never shows another person's notes. It does not return a note's full text (get_note does), and it cannot search or filter. The list can lag by up to a minute after a note is saved or deleted.",
      inputSchema: z.object({
        limit: z
          .number({ error: LIMIT_HELP })
          .int(LIMIT_HELP)
          .min(1, LIMIT_HELP)
          .max(50, LIMIT_HELP)
          .default(20)
          .describe("How many notes to return, from 1 to 50."),
        cursor: z
          .string({ error: "cursor must be the nextCursor text from the previous list_notes result." })
          .min(1, "cursor must not be empty. Leave it out to get the first page.")
          .max(1024, "cursor is too long. Leave it out to get the first page.")
          .optional()
          .describe(
            "To get the next page, pass the nextCursor value from the previous list_notes result. Leave it out for the first page.",
          ),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummarySchema).describe("The notes on this page, newest first."),
        nextCursor: z
          .string()
          .optional()
          .describe("Present only when more notes remain. Pass it as cursor to get the next page."),
      }),
      annotations: READS_ONLY,
    },
    ({ limit, cursor }) =>
      safely(
        cursor
          ? "The notes could not be listed. The cursor may be wrong or out of date: call list_notes without a cursor to start again from the first page."
          : "The notes could not be listed because the notes store did not respond. Try again in a moment.",
        async () => {
          const page = await listNotes(caller, { limit, cursor });

          const lines = page.notes.map(
            (note) =>
              `- ${note.id} | ${note.account} | ${note.kind} | ${whenOf(note.createdAt)} | ${note.preview}`,
          );
          const count = page.notes.length;
          let heading = `${count} ${count === 1 ? "note" : "notes"}, newest first:`;
          if (page.notes.length === 0) {
            heading = cursor
              ? "There are no notes on this page. If you expected more, the cursor may be wrong or out of date: call list_notes without a cursor to start again."
              : "There are no notes yet. create_note saves one.";
          }
          const more = page.nextCursor
            ? [`More notes remain. Next page: call list_notes with cursor "${page.nextCursor}".`]
            : [];

          return result([heading, ...lines, ...more].join("\n"), page);
        },
      ),
  );

  server.registerTool(
    "get_note",
    {
      title: "Get a note",
      description:
        "Fetch one of the signed-in user's own account notes in full by its id. Use it when the summary from list_notes is not enough. The id comes from list_notes or create_note.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: noteSchema,
      annotations: READS_ONLY,
    },
    ({ id }) =>
      safely(
        "The note could not be read because the notes store did not respond. Try again in a moment.",
        async () => {
          const note = await getNote(caller, id);
          return note ? result(describeNote(note), note) : notFound(id);
        },
      ),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one of the signed-in user's own account notes by its id. This cannot be undone. The id comes from list_notes or create_note.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({
        deleted: z.literal(true),
        id: z.string().describe("The id of the note that was deleted."),
      }),
      // It removes data for good, so the client should confirm with the user.
      // Deleting the same note twice changes nothing more, so it is idempotent.
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ id }) =>
      safely(
        "The note could not be deleted because the notes store did not respond. Call get_note to check whether it still exists, then try again.",
        async () => {
          const deleted = await deleteNote(caller, id);
          if (!deleted) return notFound(id);
          return result(`Deleted note ${id}.`, { deleted: true, id });
        },
      ),
  );
}
