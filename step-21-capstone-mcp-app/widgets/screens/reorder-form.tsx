// The reorder form: the screen of open_reorder_form.
//
// The form itself is the form part (parts/form.tsx), one of the approved
// parts. This file is the screen around it: it waits for the tool's answer,
// then draws the form from it.

import { reorderFormSchema } from "../../src/widget-contract";
import { useHost } from "../host";
import { Form } from "../parts/form";
import { Shell } from "../ui";

export { Form, Receipt, Unsure } from "../parts/form";

export function ReorderFormScreen() {
  const host = useHost("reorder-form", reorderFormSchema);
  return (
    <Shell host={host} title="Reorder" waiting="Loading your suppliers and what it is time to reorder…">
      {(form) => <Form form={form} host={host} />}
    </Shell>
  );
}
