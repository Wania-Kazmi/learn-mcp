// wrangler.jsonc, read as an object, for tests (step 18). The file is JSON
// with comments; this takes the comments out, and any comma before a closing
// bracket, and parses what is left. Text inside quotes is left as it is, so a
// "//" in an address is not taken for a comment.

import configText from "../wrangler.jsonc?raw";

export function parseJsonc(text: string): unknown {
  let json = "";
  let inString = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (inString) {
      json += char;
      if (char === "\\") json += text[++at] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      json += char;
    } else if (text.startsWith("//", at)) {
      while (at < text.length && text[at] !== "\n") at++;
      json += "\n";
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 1;
    } else {
      json += char;
    }
  }
  return JSON.parse(json.replace(/,(\s*[}\]])/g, "$1"));
}

/** The parts of one environment's settings that the tests read. */
export type WorkerSettings = {
  name?: string;
  d1_databases?: { binding: string; database_name: string; database_id: string }[];
  hyperdrive?: { binding: string; id: string }[];
  kv_namespaces?: { binding: string; id: string }[];
  ratelimits?: { name: string; namespace_id: string; simple: { limit: number; period: number } }[];
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  workflows?: { name: string; binding: string; class_name: string }[];
  queues?: {
    producers: { queue: string; binding: string }[];
    consumers: { queue: string; max_retries?: number; dead_letter_queue?: string; max_batch_size?: number; max_concurrency?: number }[];
  };
  ai?: { binding: string };
  vars?: Record<string, string>;
  secrets?: { required: string[] };
};

export type WranglerConfig = WorkerSettings & {
  name: string;
  env?: Record<string, WorkerSettings>;
  migrations?: { tag: string; new_sqlite_classes?: string[] }[];
  exports?: Record<string, unknown>;
};

export const wranglerConfig = parseJsonc(configText) as WranglerConfig;
