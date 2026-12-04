// Arguments that are right for each tool of this server, in a company that
// holds the sample distributor.
//
// Tests that try something on EVERY tool use them: with right arguments, the
// thing being tried is the only reason a call can be refused. A test in
// tests/tenancy/cross-tenant.test.ts checks that this list names exactly the
// tools the server has, so a new tool cannot be left out.

export const GOOD_ARGUMENTS: Record<string, Record<string, unknown>> = {
  // The stock.
  list_stock: {},
  get_product: { product: "RICE-BAS-5" },
  list_stock_movements: {},
  list_stock_alerts: {},
  record_stock_movement: { kind: "goods_out", lines: [{ product: "DET-3", units: 1 }] },
  record_stock_count: { lines: [{ product: "DET-3", counted: 1 }] },
  receive_delivery: { po_number: "PO-1043", delivery_note: "A-NOTE-FOR-THIS-TEST" },
  // The catalogue.
  list_suppliers: {},
  save_supplier: { name: "Ravi Rice Mills", lead_time_days: 4 },
  save_product: { sku: "DET-3", reorder_level: 30 },
  // Purchasing.
  open_reorder_form: {},
  list_purchase_orders: {},
  get_purchase_order: { po_number: "PO-1001" },
  create_purchase_order: { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] },
  approve_purchase_order: { po_number: "PO-1044" },
  cancel_purchase_order: { po_number: "PO-1044", reason: "A reason that is only here for this test" },
  add_to_po_draft: { lines: [{ product: "DET-3", quantity: 1 }] },
  view_po_draft: {},
  clear_po_draft: {},
  submit_po_draft: {},
  show_dashboard: { panels: [{ show: "stock_totals" }] },
  // The company.
  list_company_members: {},
  list_my_companies: {},
  get_company_settings: {},
  update_company_settings: { currency: "PKR", approval_threshold: 100_000 },
  list_audit_log: {},
  get_company_playbook: {},
  update_company_playbook: { reorder_rules: ["A rule that is only here for this test"], stock_terms: [], sign_off_steps: [], expected_version: 0 },
  invite_member: { email: "somebody@example.com" },
  remove_member: { email: "somebody@example.com" },
  // The company's plan.
  get_my_plan: {},
  upgrade_plan: { plan: "pro" },
};
