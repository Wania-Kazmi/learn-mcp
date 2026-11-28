// A DELIBERATELY BAD TOOL. Do not copy it.
//
// It does the same job as create_note in tools.ts, badly, so the two can be
// compared (see TOOL-DESIGN.md). It is never part of the real server:
// server.ts does not import this file, so it is not deployed.
// Each numbered comment marks one design mistake.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "./notes";

export function registerBadNoteTool(server: McpServer): void {
  server.registerTool(
    // 1. A vague name. Process what? The model has to guess.
    "process",
    {
      // 2. No title and no description. The model reads these to decide when
      //    to call a tool. Here it has nothing to read.

      // 3. A loose schema. Both fields take any text of any length, neither
      //    is explained, and "type" has no list of allowed values.
      inputSchema: z.object({
        data: z.string(),
        type: z.string().optional(),
      }),

      // 4. No output schema, so a client cannot check or display the result.
      // 5. No annotations, so a client cannot tell that this tool writes data.
    },
    async ({ data, type }) => {
      // 6. One field carries two things. The code has to guess where the
      //    account name ends and the note begins.
      const [account = "", ...rest] = data.split(":");

      // 7. An unknown "type" is quietly changed instead of being refused, so
      //    the model never learns that it sent something wrong.
      const kind = type === "call" || type === "meeting" ? type : "other";

      // 8. No error handling. If KV fails, the model gets a raw JavaScript error.
      await createNote({ account, kind, body: rest.join(":") });

      // 9. The result says nothing useful. Without the new note's id, the
      //    model cannot read or delete what it just saved.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
