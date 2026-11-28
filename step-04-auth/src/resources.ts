// Notes as resources.
//
// A resource is data at a fixed address (a URI). A tool is called by the
// model. A resource is chosen by the app or the person using it, for example
// "attach this note to my chat". The same notes are reachable both ways.
//
// Both ways go through the same store with the same caller, so a resource
// shows a user exactly the notes the tools show them, and no one else's.

import {
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { Caller } from "./caller";
import { describeNote, whenOf } from "./format";
import {
  DamagedNoteError,
  NOTE_ID_PATTERN,
  type NoteSummary,
  getNote,
  listNotes,
} from "./notes";

/** Every note has the address note://<its id>. */
const NOTE_URI_TEMPLATE = "note://{id}";

/**
 * How many notes resources/list shows, newest first. An older note is not
 * listed, but it can still be read by its address, and list_notes pages
 * through all of them.
 */
const LISTED_NOTES = 50;

function noteUri(id: string): string {
  return `note://${id}`;
}

/** One entry in the list of resources: enough for a person to pick the right note. */
function toResource(note: NoteSummary) {
  const label = `${note.account}, ${note.kind}, ${whenOf(note.createdAt)}`;
  return {
    uri: noteUri(note.id),
    name: label,
    title: label,
    description: note.preview,
    mimeType: "text/plain",
  };
}

/**
 * Registers the note resources on a server. The factory calls this for every
 * request, with the caller that request was verified for.
 */
export function registerNoteResources(server: McpServer, caller: Caller): void {
  server.registerResource(
    "note",
    // One template covers every note. Its `list` function answers
    // resources/list, so a client can show the caller's notes for them to choose.
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      list: async () => {
        try {
          const page = await listNotes(caller, { limit: LISTED_NOTES });
          return { resources: page.notes.map(toResource) };
        } catch (error) {
          console.error("Listing note resources failed:", error);
          throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            "The notes could not be listed because the notes store did not respond. Try again in a moment.",
          );
        }
      },
    }),
    {
      title: "Account note",
      description:
        "One account note as plain text: the account, the kind of contact, when it was saved and the full text.",
      mimeType: "text/plain",
    },
    // Answers resources/read for one address, such as note://note_8204….
    async (uri, { id }) => {
      const noteId = String(id);

      let note = null;
      try {
        // An id of the wrong shape cannot exist, so it is not looked up at all.
        note = NOTE_ID_PATTERN.test(noteId) ? await getNote(caller, noteId) : null;
      } catch (error) {
        console.error(`Reading ${uri.href} failed:`, error);
        // The real cause stays in the log. The client gets a plain message.
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          error instanceof DamagedNoteError
            ? "This note's stored data is damaged and cannot be read. The delete_note tool can remove it."
            : "The note could not be read right now. Try again in a moment.",
        );
      }

      // The spec requires this exact kind of error for an address that does not
      // exist. Another user's note gets the same answer as one that was never saved.
      if (!note) throw new ResourceNotFoundError(uri.href);

      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: describeNote(note) }],
      };
    },
  );
}
