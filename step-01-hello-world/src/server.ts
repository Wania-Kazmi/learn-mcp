import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Builds a brand-new MCP server.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  // Neither tool changes anything or talks to another service, so a client
  // may run them without asking the user first.
  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for one person, by name. Use it when the user asks to greet, welcome or say hello to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "name must not be empty")
          .max(100, "name must be 100 characters or fewer")
          .describe('The name of the person to greet, for example "Wania".'),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text."),
      }),
      annotations: readOnly,
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        'Return the current date and time, in UTC or in one IANA time zone such as "Asia/Karachi". Use it when the user asks what the time or date is right now. It does not convert other times between zones.',
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1, "timezone must not be empty")
          .max(64, "timezone must be 64 characters or fewer")
          .optional()
          .describe(
            'IANA time zone name, for example "Asia/Karachi" or "Europe/London". Leave it out for UTC.',
          ),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The time zone that was used."),
        localTime: z
          .string()
          .describe("The date and time in that zone, written out for a person."),
        utc: z.string().describe("The same moment in UTC, in ISO 8601 format."),
      }),
      annotations: readOnly,
    },
    async ({ timezone }) => {
      const formatter = makeFormatter(timezone ?? "UTC");
      if (!formatter) {
        // A recoverable error: it tells the model what to send instead.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi" or "UTC", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      // Read the clock inside the handler, so every call gets its own time.
      const now = new Date();
      const result = {
        timezone: formatter.resolvedOptions().timeZone,
        localTime: formatter.format(now),
        utc: now.toISOString(),
      };
      return {
        content: [
          { type: "text", text: `Time in ${result.timezone}: ${result.localTime}.` },
        ],
        structuredContent: result,
      };
    },
  );

  return server;
}

/** Returns a date formatter for the zone, or undefined when the zone name isn't valid. */
function makeFormatter(timeZone: string): Intl.DateTimeFormat | undefined {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      dateStyle: "full",
      timeStyle: "long",
      timeZone,
    });
  } catch {
    // Intl throws a RangeError for a zone name it doesn't know.
    return undefined;
  }
}
