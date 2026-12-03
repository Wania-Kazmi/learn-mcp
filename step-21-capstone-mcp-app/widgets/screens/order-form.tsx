// The order form: the screen of open_order_form.
//
// The form itself is the form part (parts/form.tsx), one of the approved
// parts (step 19). This file is the screen around it: it waits for the
// tool's answer, then draws the form from it.

import { orderFormSchema } from "../../src/widget-contract";
import { useHost } from "../host";
import { Form } from "../parts/form";
import { Shell } from "../ui";

export { Form, Receipt, Unsure } from "../parts/form";

export function OrderForm() {
  const host = useHost("order-form", orderFormSchema);
  return (
    <Shell host={host} title="New order" waiting="Loading your customers and products…">
      {(form) => <Form form={form} host={host} />}
    </Shell>
  );
}
