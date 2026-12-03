// Arguments that are right for each tool of this server.
//
// Tests that try something on EVERY tool use them: with right arguments, the
// thing being tried is the only reason a call can be refused. A test in
// tests/tenancy/cross-tenant.test.ts checks that this list names exactly the
// tools the server has, so a new tool cannot be left out.

export const GOOD_ARGUMENTS: Record<string, Record<string, unknown>> = {
  describe_schema: {},
  answer_business_question: { question: "monthly_revenue" },
  list_orders: {},
  get_order: { order_no: "SO-1001" },
  get_sales_summary: { group_by: "month" },
  show_dashboard: { panels: [{ show: "totals" }] },
  create_order: { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] },
  list_company_members: {},
  list_my_companies: {},
  get_company_settings: {},
  update_company_settings: { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 20_000 },
  list_recent_events: {},
  list_audit_log: {},
  get_company_playbook: {},
  update_company_playbook: { sales_targets: ["A target that is only here for this test"], product_terms: [], sign_off_steps: [], expected_version: 0 },
  invite_member: { email: "somebody@example.com" },
  remove_member: { email: "somebody@example.com" },
  search_sales_policy: { question: "How much discount can I give?" },
  find_products: { looking_for: "something to wash clothes with" },
  add_policy_document: { document_id: "trial", title: "Trial policy", text: "1. A rule that is only here for this test." },
  open_order_form: {},
  add_to_draft: { items: [{ product: "Cooking Oil 5L", quantity: 1 }] },
  view_draft: {},
  clear_draft: {},
  submit_draft: {},
  bulk_import_orders: { csv: "ordered_on,customer,product,quantity\n2026-11-02,Lahore Traders,Cooking Oil 5L,1" },
  get_import_status: {},
  start_sales_report: { year: 2026 },
  generate_sales_report: { from_month: "2026-01", to_month: "2026-03" },
  get_report_status: {},
  approve_report: { report_id: "0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f" },
  // The company's plan (step 20).
  get_my_plan: {},
  upgrade_plan: { plan: "pro" },
};
