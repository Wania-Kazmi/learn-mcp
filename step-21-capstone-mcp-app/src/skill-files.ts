// The files of the shared skill, as the Worker carries them.
//
// The skill is a folder in this repo, skills/weekly-reorder-review/, beside
// the tools it describes. It is in git with them, so a change to a tool and
// the change to the skill that explains it travel in one commit, and every
// connected chat app gets both at once.
//
// A Worker has no folder to read from when it runs. So the two files are
// built into the Worker as text: the rule for .md files in wrangler.jsonc
// tells the bundler to hand each one over as a string. "npm run check:bundle"
// bundles the Worker the way a deploy does, without deploying, and fails if
// the bundler cannot take a file.
//
// The text holds nothing of any company. It is the same for everybody.

import reviewSkill from "../skills/weekly-reorder-review/SKILL.md";
import reviewFormat from "../skills/weekly-reorder-review/references/review-format.md";

/** The name of the shared skill. The last part of its address must be this name. */
export const REVIEW_SKILL = "weekly-reorder-review";

/** The shared skill's files, by their path inside the skill's folder. */
export const REVIEW_SKILL_FILES: Readonly<Record<string, string>> = {
  "SKILL.md": reviewSkill,
  "references/review-format.md": reviewFormat,
};

/**
 * The steps of the weekly reorder review, as the skill lists them under
 * "## The steps": the numbered lines, without their numbers.
 *
 * WHY THE SERVER READS ITS OWN SKILL. A chat app that cannot load skills
 * still gets these steps, from get_company_playbook. They are read from the
 * skill's own text, so the two can never say different things.
 */
export function reviewSteps(skill: string = reviewSkill): string[] {
  const start = skill.indexOf("\n## The steps\n");
  if (start < 0) return [];
  const rest = skill.slice(start + "\n## The steps\n".length);
  const end = rest.indexOf("\n## ");
  return (end < 0 ? rest : rest.slice(0, end))
    .split("\n")
    .map((line) => /^\d+\.\s+(.*)$/.exec(line.trim())?.[1])
    .filter((step): step is string => step !== undefined);
}
