#!/usr/bin/env bash
# npm run check:architecture        (CI runs it on every push)
#
# THE ARCHITECTURE CHECK (step 17). ARCHITECTURE.md lists six boundaries the
# server must stay inside. Coding agents write most of the changes now, and
# nobody reads every line, so this script reads the source for them: for each
# rule it searches for the thing the rule forbids, and fails, naming the rule,
# the file and the line, when it finds it outside the files the rule allows.
#
# It also fails, rather than pass, when it cannot do its job: when a folder or
# a file a rule names is missing, when a search goes wrong, or when a search
# finds nothing at all where the rule says the thing lives. That last one
# keeps a renamed function, or a pattern that no longer matches the code, from
# leaving a rule quietly unchecked.
#
# WHAT IT CANNOT CATCH. A search sees text, not meaning:
#   - a name built while the code runs: env["BETTER_" + "AUTH_SECRET"],
#     env[name], or a module loaded through a variable;
#   - where a value comes from: a key built by tenantKey from a company id
#     that came from a tool's input looks like any other key (the cross-tenant
#     suite in tests/tenancy/ catches that, by behaviour);
#   - a key or name built by hand without the word "org";
#   - a secret written into a log or a tool result (test/ tests that);
#   - code after a comment marker on the same line, files other than .ts and
#     .tsx, and imports of packages other than the database drivers;
#   - in rule 5, an input field whose name hides what it is ("account" for a
#     company id): the strict schemas refuse any field nobody declared, and
#     the tests send company fields to the tools;
#   - in rule 6, the email binding reached without the text ".EMAIL" (taken
#     out of env by another name), and WHEN a file sends: that the email goes
#     after the transaction has ended is a test's to prove.
# It is a fence, not a proof: the tests prove what the server does, and this
# keeps its shape.
#
# It runs on macOS (bash 3.2, BSD grep and awk) and in CI (Ubuntu's bash, GNU
# grep and mawk), so it uses only what all of them have.

set -u
cd "$(dirname "$0")/.." || exit 2

broken=0        # breaks of a rule
cannot_run=0    # reasons the check could not do its job
ERRORS=$(mktemp "${TMPDIR:-/tmp}/check-architecture.XXXXXX") || exit 2
trap 'rm -f "$ERRORS"' EXIT

# What runs in the Worker or in a chat app: rules 1 to 3 are about these.
SERVER="src widgets"

broke() { printf 'FAIL  rule %s: %s\n' "$1" "$2"; broken=$((broken + 1)); }
cannot() { printf 'CHECK CANNOT RUN: %s\n' "$1"; cannot_run=$((cannot_run + 1)); }

# search [-i] PATTERN FOLDER...
# Sets FOUND to every matching line of the folders' .ts and .tsx files (not
# .d.ts), as file:line:text, leaving out comment lines. A search that goes
# wrong (grep's status 2) is reported, never taken for "nothing found".
FOUND=""
search() {
  local flags="-rnE"
  if [ "$1" = "-i" ]; then flags="-rniE"; shift; fi
  local pattern="$1"
  shift
  local out status
  out=$(grep $flags --include='*.ts' --include='*.tsx' -e "$pattern" "$@" 2>"$ERRORS")
  status=$?
  if [ "$status" -gt 1 ]; then
    cannot "the search for /$pattern/ in $* went wrong: $(head -c 300 "$ERRORS")"
    FOUND=""
    return
  fi
  FOUND=$(printf '%s\n' "$out" | awk '
    $0 == "" { next }
    { file = $0; sub(/:.*/, "", file) }
    file ~ /\.d\.ts$/ { next }
    { text = $0; sub(/^[^:]*:[0-9]+:/, "", text) }
    text ~ /^[ \t]*(\/\/|\/\*|\*)/ { next }
    { print }')
}

# outside FILE... : the lines of FOUND that are not in one of the files.
outside() {
  printf '%s\n' "$FOUND" | awk -v allowed="$*" '
    BEGIN { n = split(allowed, list, " "); for (i = 1; i <= n; i++) ok[list[i]] = 1 }
    $0 == "" { next }
    { file = $0; sub(/:.*/, "", file); if (!(file in ok)) print }'
}

# expect FILE WHAT : FOUND must hold a line of FILE, where the rule says WHAT lives.
expect() {
  if ! printf '%s\n' "$FOUND" | awk -v f="$1:" 'index($0, f) == 1 { found = 1 } END { exit !found }'; then
    cannot "$2 was not found in $1, where the rule says it lives. The code or the search changed, so the rule is not being checked: fix the search, or propose a change to the rule."
  fi
}

# report RULE WHAT LINES : each line is one break of the rule.
report() {
  local line
  [ -z "$3" ] && return 0
  while IFS= read -r line; do
    [ -n "$line" ] && broke "$1" "$2: $line"
  done <<< "$3"
}

# imports_leaving FOLDER : sets FOUND to the relative imports of the folder's
# files that lead out of it, as file:line:target (target without .ts or ?raw).
imports_leaving() {
  local folder="$1"
  search "(from|import)[[:space:]]*\(?[[:space:]]*[\"']\.\.?/" "$folder"
  FOUND=$(printf '%s\n' "$FOUND" | awk -v folder="$folder" -v q="'" '
    function resolve(file, spec,    n, i, top, parts, m, segs, stack, out) {
      n = split(file, parts, "/"); top = 0
      for (i = 1; i < n; i++) stack[++top] = parts[i]
      m = split(spec, segs, "/")
      for (i = 1; i <= m; i++) {
        if (segs[i] == "." || segs[i] == "") continue
        if (segs[i] == "..") { if (top == 0) return "(outside the step)"; top--; continue }
        stack[++top] = segs[i]
      }
      out = stack[1]
      for (i = 2; i <= top; i++) out = out "/" stack[i]
      return out
    }
    $0 == "" { next }
    {
      file = $0; sub(/:.*/, "", file)
      rest = $0; sub(/^[^:]*:/, "", rest)
      lineno = rest; sub(/:.*/, "", lineno)
      quoted = "[\"" q "]\\.\\.?/[^\"" q "]+[\"" q "]"
      if (match(rest, quoted)) {
        spec = substr(rest, RSTART + 1, RLENGTH - 2)
        sub(/\?.*$/, "", spec)
        target = resolve(file, spec)
        sub(/\.(ts|tsx|js|mjs)$/, "", target)
        if (index(target "/", folder "/") != 1) print file ":" lineno ":" target
      }
    }')
}

# expect_target TARGET WHAT : FOUND (from imports_leaving) must import TARGET.
expect_target() {
  if ! printf '%s\n' "$FOUND" | awk -F: -v t="$1" '$3 == t { found = 1 } END { exit !found }'; then
    cannot "$2 was not found. The code or the search changed, so the rule is not being checked."
  fi
}

# ok_if_unbroken SINCE RULE NAME : prints "ok" when the rule's searches found no break.
ok_if_unbroken() {
  [ "$broken" -eq "$1" ] && printf 'ok    rule %s: %s\n' "$2" "$3"
  return 0
}

echo "The architecture check: the rules of ARCHITECTURE.md, in the source."

# Everything the rules name must exist, or the rules check nothing.
for folder in src widgets scripts test tests; do
  [ -d "$folder" ] || cannot "the folder $folder/ is missing"
done
for file in src/for-tenant.ts src/connection.ts src/tenant.ts src/my-state.ts src/auth.ts src/seal.ts \
  src/confirmations.ts src/stripe.ts src/tool-inputs.ts src/widget-contract.ts src/events.ts \
  src/alert-sending.ts src/alert-email.ts src/movement-tools.ts; do
  [ -f "$file" ] || cannot "$file is missing, and a rule names it: propose a change to the rule in ARCHITECTURE.md and here, in a commit of its own"
done
if [ "$cannot_run" -gt 0 ]; then
  echo "The check could not do its job (above). That counts as a failure."
  exit 2
fi

# Rule 1. Only src/for-tenant.ts opens a database transaction and tells the
# database the company. src/connection.ts is the only file that imports the
# database driver, and only src/for-tenant.ts imports src/connection.ts.
since=$broken
search "set_config" $SERVER
expect src/for-tenant.ts "set_config"
report 1 "set_config outside src/for-tenant.ts" "$(outside src/for-tenant.ts)"
search -i "[\"'\`](begin|rollback)( read only)?[\"'\`]" $SERVER
expect src/for-tenant.ts "a BEGIN statement"
report 1 "a BEGIN or ROLLBACK outside src/for-tenant.ts" "$(outside src/for-tenant.ts)"
search -i "[\"'\`]commit[\"'\`]" $SERVER
report 1 "a COMMIT outside src/connection.ts and src/for-tenant.ts" "$(outside src/connection.ts src/for-tenant.ts)"
search "(from|import)[[:space:]]*\(?[[:space:]]*[\"'](pg|postgres|@neondatabase/serverless)[\"']" $SERVER
expect src/connection.ts "the import of the database driver"
report 1 "the database driver imported outside src/connection.ts" "$(outside src/connection.ts)"
search "(from|import)[[:space:]]*\(?[[:space:]]*[\"']\./connection(\.ts)?[\"']" src
expect src/for-tenant.ts "the import of src/connection.ts"
report 1 "src/connection.ts imported outside src/for-tenant.ts" "$(outside src/for-tenant.ts)"
ok_if_unbroken "$since" 1 "only src/for-tenant.ts opens a transaction and sets the company"

# Rule 2. Only src/tenant.ts builds a company's keys and Durable Object
# names, and only src/my-state.ts gets a Durable Object, always by a
# tenantObjectName(...). (Until step 21 the rule also named Workers KV: the
# product keeps nothing there now.)
since=$broken
search "USER_STATE|\.(getByName|idFromName|idFromString|newUniqueId)[[:space:]]*\(" $SERVER
expect src/my-state.ts "the Durable Object binding USER_STATE"
report 2 "a Durable Object reached outside src/my-state.ts" "$(outside src/my-state.ts)"
search "\.(getByName|idFromName)[[:space:]]*\(" src/my-state.ts
report 2 "a Durable Object named without tenantObjectName" "$(printf '%s\n' "$FOUND" | grep -v 'tenantObjectName(')"
search "[\"'\`]org:|\[[[:space:]]*[\"']org[\"'][[:space:]]*," $SERVER
expect src/tenant.ts "the building of an \"org\" key"
report 2 "a key or name that starts with \"org\" built outside src/tenant.ts" "$(outside src/tenant.ts)"
search "function[[:space:]]+(tenantKey|tenantObjectName)[^A-Za-z0-9_]|(const|let|var)[[:space:]]+(tenantKey|tenantObjectName)[[:space:]]*=" $SERVER
expect src/tenant.ts "tenantKey and tenantObjectName"
report 2 "a second tenantKey or tenantObjectName outside src/tenant.ts" "$(outside src/tenant.ts)"
ok_if_unbroken "$since" 2 "only src/tenant.ts builds a company's keys and Durable Object names"

# Rule 3. Each secret is read only by the files that use it.
since=$broken
search "BETTER_AUTH_SECRET" $SERVER
expect src/auth.ts "BETTER_AUTH_SECRET"
expect src/seal.ts "BETTER_AUTH_SECRET"
report 3 "BETTER_AUTH_SECRET outside src/auth.ts and src/seal.ts" "$(outside src/auth.ts src/seal.ts)"
search "CONFIRMATION_SECRET" $SERVER
expect src/confirmations.ts "CONFIRMATION_SECRET"
report 3 "CONFIRMATION_SECRET outside src/confirmations.ts" "$(outside src/confirmations.ts)"
search "connectionString" $SERVER
expect src/connection.ts "the database address (connectionString)"
report 3 "the database address (connectionString) outside src/connection.ts" "$(outside src/connection.ts)"
# Stripe's two secrets (step 20): the test-mode key that makes Checkout Sessions, and the one that checks the webhook's signature.
search "STRIPE_SECRET_KEY" $SERVER
expect src/stripe.ts "STRIPE_SECRET_KEY"
report 3 "STRIPE_SECRET_KEY outside src/stripe.ts" "$(outside src/stripe.ts)"
search "STRIPE_WEBHOOK_SECRET" $SERVER
expect src/stripe.ts "STRIPE_WEBHOOK_SECRET"
report 3 "STRIPE_WEBHOOK_SECRET outside src/stripe.ts" "$(outside src/stripe.ts)"
ok_if_unbroken "$since" 3 "each secret is read only where it is used"

# Rule 4. Which folders may import which (test/ and tests/ may import anything).
since=$broken
imports_leaving src
expect_target "dist/widgets.generated" "src/'s import of the built screens"
report 4 "src/ may import from outside src/ only dist/widgets.generated and skills/" \
  "$(printf '%s\n' "$FOUND" | awk -F: '$0 != "" && $3 != "dist/widgets.generated" && $3 !~ /^skills\//')"
imports_leaving widgets
expect_target "src/widget-contract" "widgets/' import of src/widget-contract.ts"
report 4 "widgets/ may import from outside widgets/ only src/widget-contract.ts" \
  "$(printf '%s\n' "$FOUND" | awk -F: '$0 != "" && $3 != "src/widget-contract"')"
imports_leaving scripts
expect_target "src/widget-contract" "scripts/' import of src/widget-contract.ts"
report 4 "scripts/ may import from src/ only widget-contract" \
  "$(printf '%s\n' "$FOUND" | awk -F: '$0 != "" && $3 != "src/widget-contract"')"
ok_if_unbroken "$since" 4 "each folder imports only what it may"

# Rule 5. No tool input or event argument takes a company or a person, and
# every input schema is strict. The schema of an input runs from
# "inputSchema:" to the tool's outputSchema, annotations or _meta (or the
# event's payloadSchema). An event's arguments are a "const ...Args =".
since=$broken
INPUTS=$(find src -name '*.ts' ! -name '*.d.ts' -print | sort | xargs awk '
  FNR == 1 { inblock = 0; want = 0 }
  /^[ \t]*(\/\/|\/\*|\*)/ { next }
  want {
    joined = pending $0; gsub(/[ \t]/, "", joined)
    if (joined !~ /^z\.(strictObject|toJSONSchema)\(/) print "notstrict:" FILENAME ":" start
    want = 0
  }
  /inputSchema[ \t]*:/ {
    schemas++; inblock = 1; start = FNR; count = 0
    after = $0; sub(/.*inputSchema[ \t]*:/, "", after); gsub(/[ \t]/, "", after)
    if (after == "" || after == "z") { pending = after; want = 1 }
    else if (after !~ /^z\.(strictObject|toJSONSchema)\(/) print "notstrict:" FILENAME ":" FNR
  }
  inblock {
    if (FNR > start && ($0 ~ /outputSchema|annotations[ \t]*:|_meta[ \t]*:|payloadSchema/ || ++count > 80)) inblock = 0
    else if (tolower($0) ~ /(org_?id|company_?id|tenant_?id|user_?id|member_?id)"?[ \t]*:/) print "idfield:" FILENAME ":" FNR ":" $0
  }
  FILENAME ~ /tool-inputs\.ts$/ && tolower($0) ~ /(org_?id|company_?id|tenant_?id|user_?id|member_?id)"?[ \t]*:/ { print "idfield:" FILENAME ":" FNR ":" $0 }
  /const[ \t]+[A-Za-z]+Args[ \t]*=/ {
    args++
    if ($0 !~ /z\.strictObject\(/) print "notstrict:" FILENAME ":" FNR
    if (tolower($0) ~ /(org_?id|company_?id|tenant_?id|user_?id|member_?id)"?[ \t]*:/) print "idfield:" FILENAME ":" FNR ":" $0
  }
  END { print "schemas:" schemas + 0; print "args:" args + 0 }') || cannot "the search of the input schemas went wrong"
schemas=$(printf '%s\n' "$INPUTS" | awk -F: '$1 == "schemas" { print $2 }')
args=$(printf '%s\n' "$INPUTS" | awk -F: '$1 == "args" { print $2 }')
[ "${schemas:-0}" -gt 0 ] || cannot "no inputSchema was found in src/: the code or the search changed, so rule 5 is not being checked"
[ "${args:-0}" -gt 0 ] || cannot "no event arguments (const ...Args =) were found in src/: the code or the search changed, so rule 5 is not being checked for events"
report 5 "a company or person field in an input schema" "$(printf '%s\n' "$INPUTS" | awk '/^idfield:/ { sub(/^idfield:/, ""); print }')"
report 5 "an input schema that is not z.strictObject(...)" "$(printf '%s\n' "$INPUTS" | awk '/^notstrict:/ { sub(/^notstrict:/, ""); print }')"
ok_if_unbroken "$since" 5 "no input takes a company or a person, and every input is strict ($schemas input schemas, $args event argument schemas)"

# Rule 6. Email leaves through one door: only src/alert-sending.ts touches
# the email binding, only src/alert-email.ts imports it, and only
# src/movement-tools.ts imports src/alert-email.ts.
since=$broken
search "\.EMAIL([^A-Za-z0-9_]|$)" $SERVER
expect src/alert-sending.ts "the email binding (env.EMAIL)"
report 6 "the email binding (.EMAIL) outside src/alert-sending.ts" "$(outside src/alert-sending.ts)"
search "(from|import)[[:space:]]*\(?[[:space:]]*[\"']\./alert-sending(\.ts)?[\"']" src
expect src/alert-email.ts "the import of src/alert-sending.ts"
report 6 "src/alert-sending.ts imported outside src/alert-email.ts" "$(outside src/alert-email.ts)"
search "(from|import)[[:space:]]*\(?[[:space:]]*[\"']\./alert-email(\.ts)?[\"']" src
expect src/movement-tools.ts "the import of src/alert-email.ts"
report 6 "src/alert-email.ts imported outside src/movement-tools.ts" "$(outside src/movement-tools.ts)"
ok_if_unbroken "$since" 6 "email leaves through one door"

echo
if [ "$cannot_run" -gt 0 ]; then
  echo "The check could not do its job ($cannot_run problem(s) above). That counts as a failure."
  exit 2
fi
if [ "$broken" -gt 0 ]; then
  echo "$broken break(s) of the rules in ARCHITECTURE.md. Change the code, or propose a change to the rule in a commit of its own."
  exit 1
fi
echo "All 6 rules of ARCHITECTURE.md hold."
