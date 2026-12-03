// npm run build:widgets
//
// Builds the three screens into one self-contained page (see widget-build.ts)
// and says how large it is. Wrangler runs this before "npm run dev" and
// "npm run deploy" (see "build" in wrangler.jsonc), and the test runner and
// the type check run it before they start.

import { SCREENS } from "../src/widget-contract.ts";
import { buildWidgets } from "./widget-build.ts";

const { id, bytes } = await buildWidgets();
console.log(`Built the screens (${SCREENS.join(", ")}) as build ${id}: one page of ${Math.round(bytes / 1024).toLocaleString("en-US")} kB, in dist/widgets/.`);
