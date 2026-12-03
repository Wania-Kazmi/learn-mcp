// Making a script safe to write inside a <script> element of a page.
//
// A browser reads a page as HTML first. Inside a <script> element it looks
// for one thing only: the text "</script", which ends the element. It does
// not know whether that text is code or sits inside a string. So a script
// that holds the words "</script>" anywhere, even in a message for the
// user, would be cut off there, and the rest would be shown as text on the
// page. The text "<!--" has an old rule of its own and is treated the same.
//
// Written as "<\/script" and "<\!--" they mean the same to JavaScript (a
// backslash before "/" or "!" in a string changes nothing) and nothing to
// the HTML reader.
//
// This file imports nothing, so the tests can check it.

/** A script, safe to place between <script> and </script>. */
export function safeInsideScriptElement(script: string): string {
  // "$1" puts back the word as it was written, capitals and all: only the backslash is added.
  return script.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}
