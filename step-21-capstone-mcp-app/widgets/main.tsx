// Where a screen starts.
//
// The screens are built into one bundle, because nearly all of it is
// the same for each of them: React, and the MCP Apps library. The page says
// which screen it is in data-screen (see scripts/build-widgets.ts), and this
// file draws that one.

import { createRoot } from "react-dom/client";
import { SCREENS, type ScreenName } from "../src/widget-contract";
import { DashboardScreen } from "./screens/dashboard";
import { MyPlanScreen } from "./screens/my-plan";
import { PurchaseOrderScreen } from "./screens/purchase-order";
import { ReorderFormScreen } from "./screens/reorder-form";
import { StockTableScreen } from "./screens/stock-table";

const SCREEN = {
  "stock-table": StockTableScreen,
  "reorder-form": ReorderFormScreen,
  "purchase-order": PurchaseOrderScreen,
  dashboard: DashboardScreen,
  "my-plan": MyPlanScreen,
} satisfies Record<ScreenName, () => unknown>;

const root = document.getElementById("root");
const name = root?.dataset.screen;
if (root && (SCREENS as readonly string[]).includes(name ?? "")) {
  const Screen = SCREEN[name as ScreenName];
  createRoot(root).render(<Screen />);
} else if (root) {
  root.textContent = "This page does not say which screen it is.";
}
