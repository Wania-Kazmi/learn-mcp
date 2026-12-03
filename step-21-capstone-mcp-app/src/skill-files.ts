// The files of the shared skill, as the Worker carries them.
//
// The skill is a folder in this repo, skills/monthly-sales-review/, beside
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

import reviewSkill from "../skills/monthly-sales-review/SKILL.md";
import reviewFormat from "../skills/monthly-sales-review/references/summary-format.md";

/** The name of the shared skill. The last part of its address must be this name. */
export const REVIEW_SKILL = "monthly-sales-review";

/** The shared skill's files, by their path inside the skill's folder. */
export const REVIEW_SKILL_FILES: Readonly<Record<string, string>> = {
  "SKILL.md": reviewSkill,
  "references/summary-format.md": reviewFormat,
};
