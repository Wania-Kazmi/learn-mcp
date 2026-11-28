import { type StatelessMcpHandler, createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler keeps no request data:
// for every request it calls the factory below to build a fresh McpServer.
//
// The handler also owns the notifier. A client that wants to hear about
// changes opens a long-lived stream (subscriptions/listen), and this copy of
// the Worker holds that stream open. handler.notify writes to those streams.
const handler: StatelessMcpHandler = createMcpHandler(
  () => createServer(() => handler.notify.resourcesChanged()),
  { route: "/mcp" },
);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
