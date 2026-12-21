// Shared helpers. All dynamic text is inserted via esc() or textContent (EDI data is untrusted).
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

function applyTheme(t) {
  const v = t || localStorage.getItem("proclaim_theme") || "system";
  if (v === "light" || v === "dark") document.documentElement.dataset.theme = v;
  else delete document.documentElement.dataset.theme;
  return v;
}
applyTheme();

// Record canonical page_view with referrer & UTM attribution on all static app pages
{
  const qs = new URLSearchParams(location.search);
  if (qs.get("ref")) localStorage.setItem("proclaim_ref", qs.get("ref"));
  const cleanPage = (location.pathname || "/").replace(/\.html$/, "") || "/";
  fetch("/api/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event: "page_view",
      page: cleanPage,
      referrer: document.referrer || "",
      utm_source: qs.get("utm_source") || "",
      utm_campaign: qs.get("utm_campaign") || "",
    }),
    keepalive: true,
  }).catch(() => {});
}

async function api(path, opts = {}) {
  const o = { credentials: "same-origin", ...opts };
  if (o.body && !(o.body instanceof FormData)) { o.headers = { "content-type": "application/json", ...o.headers }; o.body = JSON.stringify(o.body); }
  const r = await fetch(path, o);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || "Request failed"); e.status = r.status; e.data = data; throw e; }
  return data;
}
function show(el, text, kind = "err") { el.className = "msg " + kind; el.textContent = text; el.hidden = false; }
async function me({ required = true } = {}) {
  try { return await api("/api/me"); }
  catch (e) { if (required && e.status === 401) location.href = "/login?next=" + encodeURIComponent(location.pathname + location.hash); return null; }
}

function userInitials(user) {
  const parts = String(user?.name || user?.email || "U").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return parts[0].slice(0, 2).toUpperCase();
}

const normPath = (p) => String(p || "/").replace(/\.html$/, "") || "/";

function profileMenuHtml(user, here) {
  const initials = esc(userInitials(user));
  const cur = (p) => (normPath(here) === normPath(p) ? ' aria-current="page"' : "");
  return `<div class="profile-menu" id="pmenu">
    <button class="profile-btn" id="pbtn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="User menu">
      <span class="profile-avatar" aria-hidden="true">${initials}</span>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
    </button>
    <div class="profile-dropdown" id="pdrop" role="menu" hidden>
      <div class="profile-header">
        <strong>${esc(user.name)}</strong>
        <small>${esc(user.email)}</small>
      </div>
      <a class="profile-item" role="menuitem" href="/settings"${cur("/settings")}>
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        Settings
      </a>
      <a class="profile-item" role="menuitem" href="/billing"${cur("/billing")}>
        <svg viewBox="0 0 24 24"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
        Billing &amp; Invoices
      </a>
      <a class="profile-item" role="menuitem" href="/dashboard"${cur("/dashboard")}>
        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/></svg>
        Dashboard
      </a>
      <a class="profile-item" role="menuitem" href="/growth"${cur("/growth")}>
        <svg viewBox="0 0 24 24"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>
        Growth &amp; Referrals
      </a>
      <a class="profile-item" role="menuitem" href="/campaigns"${cur("/campaigns")}>
        <svg viewBox="0 0 24 24"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
        Email Campaigns (7-Touch)
      </a>
      <a class="profile-item" role="menuitem" href="/clients"${cur("/clients")}>
        <svg viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        Ideal Client DB (50 States)
      </a>
      <a class="profile-item" role="menuitem" href="/integrations"${cur("/integrations")}>
        <svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
        Integrations &amp; MCP
      </a>
      <a class="profile-item" role="menuitem" href="/hipaa"${cur("/hipaa")}>
        <svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
        HIPAA &amp; BAA
      </a>
      <a class="profile-item" role="menuitem" href="/account"${cur("/account")}>
        <svg viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        Account &amp; Security
      </a>
      <div class="profile-sep"></div>
      <button class="profile-item danger" role="menuitem" id="logout" type="button">
        <svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
        Log out
      </button>
    </div>
  </div>`;
}

function wireProfileMenu() {
  const btn = document.getElementById("pbtn"), drop = document.getElementById("pdrop"), wrap = document.getElementById("pmenu");
  if (btn && drop && wrap) {
    const close = () => { drop.hidden = true; btn.setAttribute("aria-expanded", "false"); };
    btn.onclick = (e) => {
      e.stopPropagation();
      const open = drop.hidden;
      drop.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
    };
    document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) close(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  }
  const lo = document.getElementById("logout");
  if (lo) lo.onclick = async () => { await api("/api/auth/logout", { method: "POST" }); location.href = "/"; };
}

function nav(user, here) {
  const links = user
    ? [["/dashboard", "Dashboard"], ["/upload", "Upload denials"], ["/integrations", "Integrations & AI"], ["/hipaa", "HIPAA form"]]
    : [["/protocol", "Protocol"], ["/#pricing", "Pricing"], ["/login", "Log in"]];
  document.getElementById("nav").innerHTML =
    `<a class="logo" href="/"><b>PRO</b>claim</a><nav aria-label="Main">` +
    links.map(([h, t]) => `<a href="${h}" ${normPath(here) === normPath(h) ? 'aria-current="page"' : ""}>${t}</a>`).join("") + `</nav>` +
    (user ? profileMenuHtml(user, here) : `<a class="btn sm" href="/signup">Sign up</a>`);
  if (user) wireProfileMenu();
}

// Same-origin path from ?next= (used after login/signup).
function nextPath(fallback) { const n = new URLSearchParams(location.search).get("next") || ""; return /^\/(?!\/)/.test(n) ? n : fallback; }
