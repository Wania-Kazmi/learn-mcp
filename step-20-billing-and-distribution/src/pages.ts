// The pages a person sees: sign in, choose a company and allow the app while
// connecting, and the page for accepting an invitation to a company.
//
// Each page is plain HTML with one small script. The script sends the person's
// answer to Better Auth, and Better Auth replies with the address to go to next.
// The pages hold no secrets and decide nothing themselves.

import type { Company } from "./companies";
import type { Scope } from "./scopes";

/** Makes text safe to put inside HTML, so a name can never become markup. */
export function escapeHtml(text: string): string {
  const replacements: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return text.replace(/[&<>"']/g, (character) => replacements[character] ?? character);
}

const STYLE = `
  :root { color-scheme: light dark; --ink: #17202a; --soft: #5d6b7a; --line: #d5dbe2; --card: #ffffff; --page: #f3f5f8; --brand: #1f5fbf; --alert: #b3261e; }
  @media (prefers-color-scheme: dark) {
    :root { --ink: #eef1f5; --soft: #a3aebb; --line: #38424e; --card: #1c232c; --page: #12171d; --brand: #7fb0ff; --alert: #ff8a80; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--page); color: var(--ink); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 28px; }
  .brand { margin: 0 0 20px; font-size: 13px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--brand); }
  h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; }
  p { margin: 0 0 16px; color: var(--soft); }
  strong { color: var(--ink); }
  label { display: block; margin: 0 0 14px; font-size: 14px; font-weight: 600; }
  input { display: block; width: 100%; margin-top: 6px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: inherit; font: inherit; }
  button { width: 100%; padding: 11px 14px; border: 1px solid var(--brand); border-radius: 8px; background: var(--brand); color: var(--card); font: inherit; font-weight: 600; cursor: pointer; }
  button.plain { margin-top: 10px; background: transparent; color: var(--ink); border-color: var(--line); }
  button.link { width: auto; padding: 0; border: 0; background: none; color: var(--brand); font-weight: 600; text-decoration: underline; }
  button:disabled { opacity: 0.6; cursor: wait; }
  ul { margin: 0 0 16px; padding-left: 20px; color: var(--ink); }
  li { margin-bottom: 6px; }
  .facts { margin: 0 0 18px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 8px; font-size: 14px; }
  .facts div + div { margin-top: 6px; }
  .small { margin: 16px 0 0; font-size: 14px; }
  [role="alert"] { margin: 0 0 14px; color: var(--alert); font-size: 14px; font-weight: 600; }
  [hidden] { display: none; }
`;

// Shared by every page's script. The address of the page carries the request
// that Better Auth signed, and each answer sends it back unchanged.
const SCRIPT_HELPERS = `
  const oauthQuery = location.search.slice(1);
  const alertBox = document.querySelector('[role="alert"]');
  function explain(message) {
    alertBox.textContent = message;
    alertBox.hidden = false;
  }
  async function send(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(function () { return {}; });
    if (response.ok) return data;
    if (data.error === "invalid_signature") {
      throw new Error("This page has expired. Go back to Claude or ChatGPT and connect again.");
    }
    throw new Error(data.message || data.error_description || "That did not work. Please try again.");
  }
  async function run(button, work) {
    alertBox.hidden = true;
    button.disabled = true;
    try {
      await work();
    } catch (error) {
      explain(error.message);
      button.disabled = false;
    }
  }
`;

/** Wraps a page body in a full HTML page, with headers that lock it down. */
function page(title: string, body: string, script: string, status = 200): Response {
  // The browser only runs a script that carries this one-time number, so
  // nothing injected into the page could run.
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · Stockroom</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<p class="brand">Stockroom</p>
${body}
</main>
${script ? `<script nonce="${nonce}">${SCRIPT_HELPERS}${script}</script>` : ""}
</body>
</html>`;

  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Only this page's own style and script may run, and it may only talk to this Worker.
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      // No other site may show these pages inside a frame and trick a click out of someone.
      "x-frame-options": "DENY",
      // The address of these pages holds the signed request. Keep it out of caches and referrers.
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

/** A page with only a message, for when something cannot continue. */
export function messagePage(title: string, message: string, status = 400): Response {
  return page(title, `<h1>${escapeHtml(title)}</h1>\n<p>${escapeHtml(message)}</p>`, "", status);
}

/**
 * Sign in, or create an account.
 *
 * It is shown in two places. While an app connects, the answer goes back to
 * Better Auth together with the signed request in the page's address. On an
 * invitation link there is no such request: after signing in, the page is
 * simply loaded again, and then shows the invitation.
 */
export function signInPage(options: { forInvitation?: boolean; forUpgrade?: boolean } = {}): Response {
  const forInvitation = options.forInvitation === true;
  // On an upgrade link (step 20): the person who asked for it signs in, and the same link then goes on to Stripe.
  const forUpgrade = options.forUpgrade === true;
  const signInIntro = forInvitation
    ? "Sign in with the email address your invitation was sent to."
    : forUpgrade
      ? "Sign in as the admin who asked to upgrade, to go on to Stripe's page."
      : "Sign in to connect your company's sales data.";
  const body = `
<h1 id="heading">Sign in</h1>
<p id="intro">${signInIntro}</p>
<p role="alert" hidden></p>
<form>
  <label id="name-row" hidden>Your name
    <input name="name" autocomplete="name" maxlength="80">
  </label>
  <label>Email
    <input name="email" type="email" autocomplete="email" required>
  </label>
  <label>Password
    <input name="password" type="password" autocomplete="current-password" minlength="8" maxlength="128" required>
  </label>
  <button id="submit">Sign in</button>
</form>
<p class="small"><span id="switch-text">New to Stockroom?</span> <button class="link" id="switch" type="button">Create an account</button></p>`;

  const script = `
  const forInvitation = ${forInvitation ? "true" : "false"};
  const reloadAfterSignIn = ${forInvitation || forUpgrade ? "true" : "false"};
  const signInIntro = ${JSON.stringify(signInIntro)};
  const form = document.querySelector("form");
  const nameRow = document.getElementById("name-row");
  const submit = document.getElementById("submit");
  let creating = false;

  const switchButton = document.getElementById("switch");
  switchButton.addEventListener("click", function () {
    creating = !creating;
    nameRow.hidden = !creating;
    form.elements.name.required = creating;
    form.elements.password.autocomplete = creating ? "new-password" : "current-password";
    document.getElementById("heading").textContent = creating ? "Create an account" : "Sign in";
    document.getElementById("intro").textContent = creating
      ? (forInvitation ? "Use the email address your invitation was sent to. You also get a company of your own." : "You get your own company, with you as its admin.")
      : signInIntro;
    submit.textContent = creating ? "Create account" : "Sign in";
    document.getElementById("switch-text").textContent = creating ? "Already have an account?" : "New to Stockroom?";
    switchButton.textContent = creating ? "Sign in" : "Create an account";
    alertBox.hidden = true;
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    run(submit, async function () {
      const answer = { email: form.elements.email.value, password: form.elements.password.value };
      if (creating) answer.name = form.elements.name.value;
      // On an invitation or upgrade link the address holds that link, not a
      // request from an app, so nothing of it is sent along.
      if (oauthQuery && !reloadAfterSignIn) answer.oauth_query = oauthQuery;
      const next = await send(creating ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", answer);
      if (reloadAfterSignIn) {
        // Signed in. Load this same address again: it now shows the invitation, or goes on to Stripe.
        location.reload();
        return;
      }
      if (next.redirect && next.url) {
        location.href = next.url;
        return;
      }
      document.querySelector("main").innerHTML =
        '<p class="brand">Stockroom</p><h1>You are signed in</h1><p>Go back to Claude or ChatGPT and connect again.</p>';
    });
  });
`;

  return page("Sign in", body, script);
}

/** Shown after sign-in to a person who belongs to more than one company. */
export function selectCompanyPage(companies: Company[]): Response {
  const buttons = companies
    .map(
      (company) =>
        `<button class="plain" type="button" data-company="${escapeHtml(company.id)}">${escapeHtml(company.name)} (${escapeHtml(company.role)})</button>`,
    )
    .join("\n");

  const body = `
<h1>Choose a company</h1>
<p>You belong to more than one company. This connection will work in the one you choose, and in no other.</p>
<p role="alert" hidden></p>
${buttons}`;

  const script = `
  document.querySelectorAll("[data-company]").forEach(function (button) {
    button.addEventListener("click", function () {
      run(button, async function () {
        await send("/api/auth/organization/set-active", { organizationId: button.dataset.company });
        const next = await send("/api/auth/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
        location.href = next.url;
      });
    });
  });
`;

  return page("Choose a company", body, script);
}

/** What the consent page says about the request it asks the person to allow. */
export type ConsentRequest = {
  /** The name the app gave itself. Anyone can choose any name. */
  clientName: string;
  /**
   * Where the person is sent back to: a site's name, or a whole address when
   * it is not a website. The app can not fake this, because Better Auth only
   * sends people to an address the app registered.
   */
  returnTo: string;
  companyName: string;
  /**
   * Set for a person with several companies: the id of the company shown
   * above. The page sends it again when they press Allow.
   */
  companyToConfirm?: string;
  userEmail: string;
  /**
   * The scopes the app asked for (step 16), from the request the sign-in
   * server signed. For an app that named none, the sign-in server names all
   * that this server allows. Null only for an address with no scope at all.
   */
  scopes: readonly string[] | null;
};

/**
 * What an app may do with the scopes it asked for: the lines of the consent
 * page (step 16). A broader scope includes the narrower ones, as at /mcp
 * (see scopes.ts). The lines are this file's own words, never the request's.
 */
export function abilitiesFor(scopes: readonly string[] | null): { text: string; choice?: Scope }[] {
  const asked = (scope: string) => scopes === null || scopes.includes(scope);
  const manages = asked("stockroom:admin");
  const writes = manages || asked("stockroom:write");
  const reads = writes || asked("stockroom:read");
  // The person may untick writing or managing: the sign-in server then gives the app only the rest of what the page's
  // address names. (Without any scope in the address there is nothing to take from, and no box.)
  const choice = (scope: Scope) => (scopes === null ? {} : { choice: scope });
  const lines = [
    ...(reads ? [{ text: "read your company's sales data and search its policies and its products, and, if you are its admin, see who belongs to it" }] : []),
    ...(writes
      ? [
          {
            text: "record new orders, drafts and imports in your name, start sales reports, and send news of new orders to an address it chooses. It can <strong>not</strong> change or delete an order",
            ...choice("stockroom:write"),
          },
        ]
      : []),
    ...(manages
      ? [{ text: "list, invite and remove the people in your company, change its settings, playbook and policy documents, publish its reports and read its audit log, if you are its admin", ...choice("stockroom:admin") }]
      : []),
    ...(asked("profile") || asked("email") ? [{ text: "see your name and your email address" }] : []),
    ...(asked("offline_access") ? [{ text: "keep this access after you close this page, until you remove the connection in that app" }] : []),
  ];
  return lines.length > 0 ? lines : [{ text: "know that you signed in, and nothing more" }];
}

/** A line of the consent page: with a box to untick when the person may leave it out. */
function abilityItem(line: { text: string; choice?: Scope }): string {
  return line.choice ? `  <li><label><input type="checkbox" data-scope="${line.choice}" checked> ${line.text}</label></li>` : `  <li>${line.text}</li>`;
}

/**
 * Asks the signed-in person whether this app may use their company's sales data.
 *
 * The list says exactly what the scopes the app asked for let it do, and no
 * more. "It can not change or delete an order" is not a promise of this page:
 * the database user the server connects as has no right to (see
 * db/migrations/0007_server_role.sql).
 */
export function consentPage(request: ConsentRequest): Response {
  const abilities = abilitiesFor(request.scopes);
  const body = `
<h1>Allow ${escapeHtml(request.clientName)} to use your company's sales data?</h1>
<p>It will be able to:</p>
<ul>
${abilities.map(abilityItem).join("\n")}
</ul>
${abilities.some((line) => line.choice) ? '<p class="small">Untick what this app should not do. You can connect it again later to allow more.</p>' : ""}
<div class="facts">
  <div>Company: <strong>${escapeHtml(request.companyName)}</strong></div>
  <div>Signed in as: <strong>${escapeHtml(request.userEmail)}</strong></div>
  <div>You will go back to: <strong>${escapeHtml(request.returnTo)}</strong></div>
</div>
<p role="alert" hidden></p>
<button id="allow" type="button" data-company="${escapeHtml(request.companyToConfirm ?? "")}" data-scopes="${escapeHtml((request.scopes ?? []).join(" "))}">Allow</button>
<button id="cancel" class="plain" type="button">Cancel</button>
<p class="small">Not you? <button class="link" id="sign-out" type="button">Sign out</button></p>`;

  const script = `
  const allow = document.getElementById("allow");
  function answer(button, accept) {
    run(button, async function () {
      // Choose the company this page showed once more, in case the choice was
      // changed in another tab while this page was open.
      if (accept && allow.dataset.company) {
        await send("/api/auth/organization/set-active", { organizationId: allow.dataset.company });
      }
      const answer = { accept: accept, oauth_query: oauthQuery };
      const scope = accept ? chosenScope() : null;
      if (scope !== null) answer.scope = scope;
      const next = await send("/api/auth/oauth2/consent", answer);
      location.href = next.url;
    });
  }
  // What the person left ticked (step 16): the scopes the app asked for, without the ones they unticked. Null when
  // they unticked nothing, and the app gets all it asked for. Managing includes writing, so it goes with it.
  function chosenScope() {
    const unticked = Array.from(document.querySelectorAll("input[data-scope]"))
      .filter(function (box) { return !box.checked; })
      .map(function (box) { return box.dataset.scope; });
    if (unticked.length === 0) return null;
    if (unticked.indexOf("stockroom:write") >= 0) unticked.push("stockroom:admin");
    return allow.dataset.scopes.split(" ").filter(function (scope) { return scope !== "" && unticked.indexOf(scope) < 0; }).join(" ");
  }
  const writeBox = document.querySelector('input[data-scope="stockroom:write"]');
  const adminBox = document.querySelector('input[data-scope="stockroom:admin"]');
  if (writeBox && adminBox) {
    writeBox.addEventListener("change", function () {
      if (!writeBox.checked) adminBox.checked = false;
      adminBox.disabled = !writeBox.checked;
    });
  }
  const cancel = document.getElementById("cancel");
  const signOut = document.getElementById("sign-out");
  allow.addEventListener("click", function () { answer(allow, true); });
  cancel.addEventListener("click", function () { answer(cancel, false); });
  signOut.addEventListener("click", function () {
    run(signOut, async function () {
      await send("/api/auth/sign-out", {});
      location.href = "/sign-in" + location.search;
    });
  });
`;

  return page("Allow access", body, script);
}

/** What the invitation page shows. All of it comes from Better Auth, for the person who is signed in. */
export type InvitationToShow = {
  /** The long random id from the link. It is sent back when the person answers. */
  id: string;
  companyName: string;
  role: string;
  inviterEmail: string;
  userEmail: string;
};

/**
 * Asks a signed-in person whether they want to join the company they were
 * invited to. Their answer goes to Better Auth, which checks once more that
 * the invitation is still waiting and is addressed to them.
 */
export function invitationPage(invitation: InvitationToShow): Response {
  const body = `
<h1>Join ${escapeHtml(invitation.companyName)}?</h1>
<p>You were invited to this company. If you join, you can connect Claude or ChatGPT to its sales data.</p>
<div class="facts">
  <div>Company: <strong>${escapeHtml(invitation.companyName)}</strong></div>
  <div>Your role: <strong>${escapeHtml(invitation.role)}</strong></div>
  <div>Invited by: <strong>${escapeHtml(invitation.inviterEmail)}</strong></div>
  <div>Signed in as: <strong>${escapeHtml(invitation.userEmail)}</strong></div>
</div>
<p role="alert" hidden></p>
<button id="join" type="button" data-invitation="${escapeHtml(invitation.id)}">Join</button>
<button id="decline" class="plain" type="button">No, thanks</button>
<p class="small">Not you? <button class="link" id="sign-out" type="button">Sign out</button></p>`;

  const script = `
  const join = document.getElementById("join");
  const decline = document.getElementById("decline");
  const signOut = document.getElementById("sign-out");
  function finish(title, message) {
    document.querySelector("main").innerHTML = '<p class="brand">Stockroom</p><h1></h1><p></p>';
    document.querySelector("h1").textContent = title;
    document.querySelector("main p:last-child").textContent = message;
  }
  join.addEventListener("click", function () {
    run(join, async function () {
      await send("/api/auth/organization/accept-invitation", { invitationId: join.dataset.invitation });
      finish("You have joined", "Go back to Claude or ChatGPT. Connect to Stockroom again, and choose this company when you are asked.");
    });
  });
  decline.addEventListener("click", function () {
    run(decline, async function () {
      await send("/api/auth/organization/reject-invitation", { invitationId: join.dataset.invitation });
      finish("Invitation declined", "Nothing was changed. You can close this page.");
    });
  });
  signOut.addEventListener("click", function () {
    run(signOut, async function () {
      await send("/api/auth/sign-out", {});
      location.reload();
    });
  });
`;

  return page("Join a company", body, script);
}

/**
 * A page for a signed-in person who cannot go on as the account they are
 * signed in with. It says why, and gives them the one thing that helps: a
 * button that signs them out and loads the same address again, where they
 * can sign in afresh. `paragraphs` are HTML, already made safe by the caller.
 */
function signOutPage(title: string, paragraphs: string[], button: string): Response {
  const body = `
<h1>${escapeHtml(title)}</h1>
${paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join("\n")}
<p role="alert" hidden></p>
<button id="sign-out" type="button">${escapeHtml(button)}</button>`;

  const script = `
  const signOut = document.getElementById("sign-out");
  signOut.addEventListener("click", function () {
    run(signOut, async function () {
      await send("/api/auth/sign-out", {});
      location.reload();
    });
  });
`;

  return page(title, body, script, 400);
}

/**
 * Shown to a signed-in person when the invitation in the link is not one
 * they can use. The words are the same for every reason, so the page does
 * not tell a stranger whether an invitation exists. The usual reason is
 * being signed in with another address, so it offers a way to sign out.
 */
export function invitationUnusablePage(userEmail: string): Response {
  return signOutPage(
    "This invitation cannot be used",
    [
      `You are signed in as <strong>${escapeHtml(userEmail)}</strong>. The invitation may be for another email address, may have been used or taken back already, or may have run out after 48 hours.`,
      "If it was sent to another address of yours, sign out and sign in with that one. Otherwise ask an admin of the company for a new link.",
    ],
    "Sign out and use another account",
  );
}

/**
 * Shown to a signed-in person who belongs to no company, which happens when
 * they were removed from the only one they had. Signing in is what gives a
 * person a company of their own (see ensureCompany in auth.ts).
 */
export function noCompanyPage(userEmail: string): Response {
  return signOutPage(
    "You have no company",
    [
      `You are signed in as <strong>${escapeHtml(userEmail)}</strong>, and you no longer belong to a company on Stockroom.`,
      "Sign out and sign in again. You then get a company of your own, and can connect.",
    ],
    "Sign out and sign in again",
  );
}

/** One plan, as the plans page shows it (step 20). */
export type PlanToShow = Readonly<{ title: string; dollarsAMonth: number; unitsAMonth: number; backgroundWork: boolean; forWhom: string }>;

/**
 * The page that only DESCRIBES the plans (step 20): what each includes and
 * costs. It has no checkout and no button to buy, so it is also the page an
 * app that may not be offered upgrades can point to (see billing-links.ts).
 */
export function plansPage(plans: readonly PlanToShow[]): Response {
  const items = plans
    .map(
      (plan) =>
        `<li><strong>${escapeHtml(plan.title)}</strong>: ${plan.dollarsAMonth === 0 ? "free" : `$${plan.dollarsAMonth} a month`}, ${plan.unitsAMonth.toLocaleString("en-US")} units a month${plan.backgroundWork ? ", with bulk imports and sales reports" : ""}. For ${escapeHtml(plan.forWhom)}.</li>`,
    )
    .join("\n");
  const body = `
<h1>Stockroom's plans</h1>
<p>Every call to Stockroom uses units of the company's month: 1 for most, 2 for a summary, 5 for a search by meaning, 8 for a dashboard. A sales report uses 30 for each month it covers, and an import 1 for each 10 rows. The units start again on the first day of each month.</p>
<ul>
${items}
</ul>
<p class="small">An admin of a company changes its plan. Payment is taken on Stripe's own page, never in the chat.</p>`;
  return page("Plans", body, "");
}
