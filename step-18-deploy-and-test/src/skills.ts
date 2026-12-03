// Skills over MCP: the know-how this server hands out beside its tools.
//
// A TOOL says what the model can do. A SKILL says how to do a job well with
// the tools: a page of instructions (a SKILL.md file), and sometimes a few
// more files it points to. A chat app that supports the Skills extension
// (io.modelcontextprotocol/skills) works with it in three steps:
//
//   skills/list      "which skills do you have?" The answer is short: for
//                    each skill its name, a description, and a list of its
//                    files with the size and a digest (a fingerprint) of each.
//   skills/get       the same entry for one skill, by its address.
//   resources/read   the text of one file, only when the model needs it.
//
// That is "progressive disclosure": the model always sees the few lines of
// the list, and the full instructions enter the conversation only when the
// job calls for them.
//
// THE CHAT APP ASKS THE USER FIRST. A skill is text that steers the model, so
// a chat app shows the user where it comes from and may ask them to approve
// it. The approval is tied to the digests in the entry. When a file changes,
// its digest changes, and the user is asked again.
//
// THIS SERVER HAS TWO SKILLS:
//
//   monthly-sales-review   the same for every company. Its files are in the
//                          repo (skills/) and hold no company's data.
//   company-playbook       written for the caller's company from its row in
//                          the database (see playbook-skill.ts). A company
//                          that has set no playbook has no such skill.
//
// WHICH COMPANY comes from the tenant context the front door verified, and
// from nothing else. A skill's address never holds a company: two companies
// ask for the same address and each gets its own page. So there is no
// address that could name another company's playbook.
//
// The methods themselves come from the MCP SDK (SkillsExtension). This file
// supplies what is specific to this server: which skills a caller has.

import { type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { type Skill, type SkillSource, SkillsExtension, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { DID_NOT_ANSWER, didNotAnswer, safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { readPlaybook } from "./playbook";
import { PLAYBOOK_DESCRIPTION, PLAYBOOK_SKILL, renderPlaybookSkill } from "./playbook-skill";
import { REVIEW_SKILL, REVIEW_SKILL_FILES } from "./skill-files";
import { type TenantContext, tenantKey } from "./tenant";

/** The address of a file of a skill. Every skill's own page is its SKILL.md. */
export const skillUri = (skill: string, file = "SKILL.md"): string => `skill://${skill}/${file}`;

/**
 * How long a chat app may keep an answer before asking again, and for whom.
 *
 * "private" means: for this caller only. The list of skills and the playbook
 * differ from company to company, so no cache between the chat app and this
 * server may hand one caller's answer to another. One minute keeps a changed
 * playbook from going unnoticed for long.
 */
export const SKILLS_CACHE = { ttlMs: 60_000, cacheScope: "private" } as const;

const MARKDOWN = "text/markdown";

/** What a chat app is told when a skill could not be prepared, and the database was not simply slow. */
export const SKILL_NOT_READY =
  "This server could not prepare the skill. It is a fault on the server's side, not in what was asked. Try once more, and if it fails again, tell the user it did not work.";

/** The files of the caller's skills, by skill and then by path. Null for a skill the caller does not have. */
type Files = Readonly<Record<string, string>> | null;

/**
 * One line in the log for each skills call: who asked for what, and how it
 * ended. Never a page's text.
 *
 * A failure is logged here and then handed to the chat app IN THIS SERVER'S
 * OWN WORDS. The MCP library passes an error's message on to the chat app as
 * it is, and a database error can name a table, an address or a row. The
 * tools keep such text in through runTool (tool-call.ts). The skills methods
 * are not tools, so this function does the same for them.
 */
async function logged<T>(tenant: TenantContext, method: string, about: Record<string, string>, work: () => Promise<T>, found: (value: T) => boolean = () => true): Promise<T> {
  const started = Date.now();
  let outcome: "ok" | "not_found" | "failed" = "ok";
  let failure: Record<string, string> = {};
  try {
    const value = await work();
    if (!found(value)) outcome = "not_found";
    return value;
  } catch (error) {
    outcome = "failed";
    failure = safeToLog(error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, didNotAnswer(error) ? DID_NOT_ANSWER : SKILL_NOT_READY);
  } finally {
    const line = JSON.stringify({ event: "skill_call", tenant: tenantKey(tenant), user: tenant.userId, app: tenant.app, method, ...about, outcome, ms: Date.now() - started, request: tenant.requestId, ...failure });
    if (outcome === "failed") console.error(line);
    else console.log(line);
  }
}

/** Which skill and which file an address names, when it has the shape of one of this server's addresses. */
function partsOf(uri: string): { skill: string; file: string } | null {
  const match = /^skill:\/\/([a-z0-9-]+)\/(.+)$/.exec(uri);
  return match?.[1] && match[2] ? { skill: match[1], file: match[2] } : null;
}

/**
 * The skills of one caller.
 *
 * It is made for each request, with the tenant the front door verified, like
 * the tools. Nothing in it is kept between requests.
 */
export function skillsFor(tenant: TenantContext): SkillSource {
  /** The files of the company's own playbook skill, or null when the company has set no playbook. */
  const playbookFiles = async (): Promise<Files> => {
    const playbook = await forTenant(tenant, (db) => readPlaybook(db, tenant.orgId));
    return playbook ? { "SKILL.md": renderPlaybookSkill(playbook) } : null;
  };

  /** The files of one skill, for this caller. Null for any name that is not one of the caller's skills. */
  const filesOf = async (skill: string): Promise<Files> => (skill === REVIEW_SKILL ? REVIEW_SKILL_FILES : skill === PLAYBOOK_SKILL ? playbookFiles() : null);

  // skillEntry reads the frontmatter, and works out the digest and the size
  // of every file from the very text that resources/read will hand out.
  const entryOf = async (skill: string, files: Files): Promise<Skill | undefined> => (files ? skillEntry(skill, { ...files }) : undefined);

  /** Says in the log that the caller's list is shorter than it should be, and why. Never the error's own message. */
  const logIncomplete = (method: string, error: unknown): void =>
    console.error(JSON.stringify({ event: "skill_list_incomplete", tenant: tenantKey(tenant), method, request: tenant.requestId, ...safeToLog(error) }));

  return {
    list: () =>
      logged(tenant, "skills/list", {}, async () => {
        const skills = [await entryOf(REVIEW_SKILL, REVIEW_SKILL_FILES)];
        try {
          skills.push(await entryOf(PLAYBOOK_SKILL, await playbookFiles()));
        } catch (error) {
          // The database could not be asked. The shared skill needs no
          // database, so it is still listed: the extension allows a list that
          // is not complete, and the playbook can still be asked for by its
          // address once the database answers again.
          logIncomplete("skills/list", error);
        }
        return { skills: skills.filter((skill) => skill !== undefined) };
      }),

    get: (uri) => {
      const named = partsOf(uri);
      // The address of a skill is the address of its SKILL.md, and of nothing else.
      if (!named || named.file !== "SKILL.md") return logged(tenant, "skills/get", { skill: "(unknown)" }, async () => undefined, () => false);
      return logged(tenant, "skills/get", { skill: named.skill }, async () => entryOf(named.skill, await filesOf(named.skill)), (entry) => entry !== undefined);
    },

    read: (uri) => {
      const named = partsOf(uri);
      if (!named) return logged(tenant, "resources/read", { skill: "(unknown)" }, async () => undefined, () => false);
      return logged(
        tenant,
        "resources/read",
        { skill: named.skill, file: named.file },
        async () => {
          const files = await filesOf(named.skill);
          // Object.hasOwn: a file is one this skill really has, never something every object has, such as "constructor".
          return files && Object.hasOwn(files, named.file) ? { text: files[named.file] ?? "", mimeType: MARKDOWN } : undefined;
        },
        (content) => content !== undefined,
      );
    },

    // What a chat app sees in its ordinary list of resources: each skill's
    // own page. To a chat app that does not know the Skills extension, a
    // skill is simply a page it can read.
    listResources: async () => {
      // Each page is described in the words of its own frontmatter, as the extension asks: the same words a chat app that knows skills is shown.
      const review = await entryOf(REVIEW_SKILL, REVIEW_SKILL_FILES);
      const mine = [{ uri: skillUri(REVIEW_SKILL), name: REVIEW_SKILL, description: review?.frontmatter.description ?? "", mimeType: MARKDOWN }];
      // Whether the company has a playbook is a database question. If it cannot be asked, the page is left out of this list, and the log says so.
      const playbook = await playbookFiles().catch((error: unknown) => {
        logIncomplete("resources/list", error);
        return null;
      });
      if (playbook) mine.push({ uri: skillUri(PLAYBOOK_SKILL), name: PLAYBOOK_SKILL, description: PLAYBOOK_DESCRIPTION, mimeType: MARKDOWN });
      return mine;
    },
  };
}

/** Serves the caller's skills on a server: the two skills methods, the files, and the server's word that it supports the extension. */
export function registerSkills(server: McpServer, tenant: TenantContext): void {
  new SkillsExtension({
    source: skillsFor(tenant),
    cacheHint: SKILLS_CACHE,
    // skillEntry (above) already refuses to build an entry that breaks a rule
    // of the extension, so this switch changes nothing today. It is the
    // second net, for a source that one day builds its entries another way:
    // fail loudly, where the default is to leave such an entry out of the
    // list with only a warning in the log.
    strict: true,
  }).attach(server);
}
