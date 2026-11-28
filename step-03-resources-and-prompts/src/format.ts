// How a note is written out as text. The tools and the resources both use
// this, so a note reads the same whichever way a client asks for it.

import type { Note } from "./notes";

/**
 * "2026-11-27T23:52:49.679Z" becomes "2026-11-27 23:52 UTC".
 *
 * The server does not know the user's time zone, so the text says UTC. A bare
 * date would be read as a local date, and it can be a day off.
 */
export function whenOf(createdAt: string): string {
  return `${createdAt.slice(0, 10)} ${createdAt.slice(11, 16)} UTC`;
}

/** One note as plain text, for a person or a model to read. */
export function describeNote(note: Note): string {
  return [
    `Note ${note.id}`,
    `Account: ${note.account}`,
    `Kind: ${note.kind}`,
    `Saved: ${whenOf(note.createdAt)}`,
    `Text: ${note.body}`,
  ].join("\n");
}
