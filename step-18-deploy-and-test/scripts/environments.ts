// Which environment a script means, and where that environment's settings are
// in wrangler.jsonc (step 18, see PRODUCTION.md).
//
// Production is the top level of wrangler.jsonc; staging is its own entry in
// the "env" block, with bindings of the same names. A script that reads or
// writes the wrong block would point one environment at the other's
// resources, so every script finds its block here, in one way that the tests
// check (test/environments.test.ts). This file imports nothing: the scripts
// run it in Node, and the tests in the Workers runtime.

/** "" is production, the top level of wrangler.jsonc; any other name is an entry of its "env" block. */
export type Environment = string;

/**
 * The environment named on a command line: --env=staging or --env staging.
 * --env=production (or --env="") means the top level. With required, a
 * command line that names none is refused: a script that writes data must
 * never fall back to production unasked.
 */
export function environmentOf(args: readonly string[], { required = false } = {}): Environment {
  const at = args.findIndex((arg) => arg === "--env" || arg.startsWith("--env="));
  if (at < 0) {
    if (required) throw new Error("Say which environment: --env=staging or --env=production.");
    return "";
  }
  const given = args[at] === "--env" ? args[at + 1] : args[at].slice("--env=".length);
  if (given === undefined || given.startsWith("--")) throw new Error("--env needs a name: --env=staging or --env=production.");
  if (args.slice(at + 1).some((arg) => arg === "--env" || arg.startsWith("--env="))) throw new Error("Name one environment only.");
  const name = given === "production" ? "" : given;
  if (name !== "" && !/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`"${given}" is not the name of an environment of wrangler.jsonc.`);
  return name;
}

/** The end of the brace that opens at `open`, skipping strings and comments. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    const char = text[at];
    if (char === '"') {
      for (at++; at < text.length && text[at] !== '"'; at++) if (text[at] === "\\") at++;
    } else if (text.startsWith("//", at)) {
      while (at < text.length && text[at] !== "\n") at++;
    } else if (char === "{") {
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) return at;
    }
  }
  throw new Error("wrangler.jsonc has a brace that is never closed.");
}

/**
 * The text of wrangler.jsonc with everything that is NOT this environment's
 * own settings blanked out, at the same length, so that a search finds only
 * this environment's entries and its positions are the file's own.
 * Production's settings are the top level: the whole file but the "env"
 * block. An environment's are its own entry of that block.
 */
export function onlyEnvironment(config: string, environment: Environment): string {
  const envAt = config.search(/"env"\s*:\s*\{/);
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  if (envAt < 0) {
    if (environment === "") return config;
    throw new Error(`wrangler.jsonc has no environment called ${environment}.`);
  }
  const envOpen = config.indexOf("{", envAt);
  const envClose = closingBrace(config, envOpen);
  if (environment === "") return config.slice(0, envAt) + blank(config.slice(envAt, envClose + 1)) + config.slice(envClose + 1);
  const entry = new RegExp(`"${environment}"\\s*:\\s*\\{`, "g");
  entry.lastIndex = envOpen;
  const found = entry.exec(config);
  if (found === null || found.index > envClose) throw new Error(`wrangler.jsonc has no environment called ${environment}.`);
  const open = found.index + found[0].length - 1;
  const close = closingBrace(config, open);
  return blank(config.slice(0, open)) + config.slice(open, close + 1) + blank(config.slice(close + 1));
}

/** The public address an environment's tokens are made for (its BETTER_AUTH_URL). */
export function addressOf(config: string, environment: Environment): string {
  const address = /"BETTER_AUTH_URL"\s*:\s*"([^"]+)"/.exec(onlyEnvironment(config, environment))?.[1];
  if (!address) throw new Error(`wrangler.jsonc names no BETTER_AUTH_URL for ${environment === "" ? "production" : environment}.`);
  return address;
}

/**
 * The id beside a Hyperdrive binding, in an environment's own settings, and
 * where it is in the text, so that it can be replaced at that very place
 * (the same binding names are in every environment).
 */
export function hyperdriveIdIn(config: string, environment: Environment, binding: string): { id: string; at: number; length: number } | null {
  const found = new RegExp(`("binding":\\s*"${binding}",\\s*"id":\\s*")([^"]+)"`).exec(onlyEnvironment(config, environment));
  return found === null ? null : { id: found[2], at: found.index + found[1].length, length: found[2].length };
}

/** The name Cloudflare gives an environment's Worker: <name>-<environment>, or the name itself for production. */
export function workerNameOf(config: string, environment: Environment): string {
  const name = /"name"\s*:\s*"([^"]+)"/.exec(config)?.[1];
  if (!name) throw new Error("wrangler.jsonc has no name.");
  return environment === "" ? name : `${name}-${environment}`;
}
