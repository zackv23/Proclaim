import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  type Env, BONUS_DEADLINE, CLAIM_STATUSES, FORM_VERSION, HIPAA_FORM_TEXT, bonusForDoctors,
  PREAUTH_CARCS, base64Url, decryptJson, encryptJson, feesAndCredit, hashPassword, hmacHex, pkceChallenge, randomHex, safeEqual, sha256Hex, uid, validateClaimInput, verifyStripeSignature,
} from "./lib";
import { carcInfo, draftAppeal, looksLike835, parse835, parseCsv, type Denial } from "./eras";
import { importDenials } from "./claims";
import { handleMcp } from "./mcp";
import { verifyAppleToken } from "./apple";
import { precheckBatch, precheckVisit, type Visit } from "./precheck";
import { checkClaim, checkClaimBatch, type Claim } from "./claimcheck";
import { CARC_GUIDES, VERTICAL_PAGES, render835DecoderPage, renderCarcGuide, renderDenialsIndex, renderEmCalculatorPage, renderVerticalPage } from "./marketing";
import { SEVEN_TOUCH_SEQUENCE, US_STATES, renderTouchEmail } from "./campaigns";
import { computeWhoWhereHow, harvestNppesState, upsertIcpClients } from "./icp";
import { analyzeEvidenceGap, listShadowRules, lookupPolicies, recordAppealOutcome, upsertPolicy, type PayerPolicy } from "./policy";

type Vars = { user: { id: string; email: string; name: string; practice_id: string; auth_provider: string }; practice: { id: string; name: string; doctor_count: number; bonus_cents: number } };
type C = Context<{ Bindings: Env; Variables: Vars }>;

const app = new Hono<{ Bindings: Env; Variables: Vars }>();
const SESSION_DAYS = 7;
const MAX_UPLOAD = 25 * 1024 * 1024;
const ip = (c: C) => c.req.header("cf-connecting-ip") ?? "unknown";
const isoPlus = (ms: number) => new Date(Date.now() + ms).toISOString();

async function audit(c: C, practiceId: string | null, userId: string | null, action: string, detail?: string) {
  await c.env.DB.prepare("INSERT INTO audit_log (practice_id,user_id,action,detail,ip) VALUES (?,?,?,?,?)")
    .bind(practiceId, userId, action, detail ?? null, ip(c)).run();
}

// Sliding-window D1 rate limiter (gracefully degrades if migration hasn't run yet).
async function checkRateLimit(c: C, key: string, maxHits: number, windowSec: number): Promise<Response | null> {
  const now = Math.floor(Date.now() / 1000);
  const bucket = `${key}:${ip(c)}`;
  try {
    const row = await c.env.DB.prepare("SELECT hits, reset_at FROM rate_limits WHERE bucket=?").bind(bucket).first<any>();
    if (!row || Number(row.reset_at) <= now) {
      await c.env.DB.prepare("INSERT OR REPLACE INTO rate_limits (bucket,hits,reset_at) VALUES (?,1,?)").bind(bucket, now + windowSec).run();
      return null;
    }
    if (Number(row.hits) >= maxHits) {
      const retryAfter = Math.max(1, Number(row.reset_at) - now);
      return c.json({ error: `Rate limit exceeded. Try again in ${retryAfter}s.` }, 429, { "retry-after": String(retryAfter) });
    }
    await c.env.DB.prepare("UPDATE rate_limits SET hits = hits + 1 WHERE bucket=?").bind(bucket).run();
    return null;
  } catch {
    return null;
  }
}
async function resetRateLimit(c: C, key: string) {
  await c.env.DB.prepare("DELETE FROM rate_limits WHERE bucket=?").bind(`${key}:${ip(c)}`).run().catch(() => {});
}

// Shared net-balance calculator (accounts for prior paid invoice settlements across /api/summary, /api/billing/status, /api/billing/checkout).
async function computePracticeBilling(db: D1Database, practiceId: string, bonusCents: number) {
  const [split, paid] = await Promise.all([
    db.prepare(
      `SELECT COALESCE(SUM(CASE WHEN carc IN (${PREAUTH_CARCS.map(() => "?").join(",")}) THEN denied_cents END),0) pre,
              COALESCE(SUM(CASE WHEN carc NOT IN (${PREAUTH_CARCS.map(() => "?").join(",")}) THEN denied_cents END),0) other
       FROM claims WHERE practice_id=?`
    ).bind(...PREAUTH_CARCS, ...PREAUTH_CARCS, practiceId).first<any>(),
    db.prepare(
      "SELECT COALESCE(SUM(amount_cents),0) paid_cents FROM billing_events WHERE practice_id=? AND status='paid' AND kind='invoice_settlement'"
    ).bind(practiceId).first<any>().catch(() => ({ paid_cents: 0 })),
  ]);
  const base = feesAndCredit(split!.pre, split!.other, bonusCents);
  const settled = Number(paid?.paid_cents || 0);
  return {
    preauth_denied_cents: split!.pre,
    other_denied_cents: split!.other,
    ...base,
    paid_settlements_cents: settled,
    amount_due_cents: Math.max(0, base.amount_due_cents - settled),
  };
}

// Global security headers on every Worker response.
app.use("*", async (c, next) => {
  await next();
  c.header("X-WZV-Entity", "WZV");
  c.header("X-Frame-Options", "DENY");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  c.header("Cross-Origin-Opener-Policy", "same-origin");
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
});

// Basic CSRF defence: state-changing requests must be same-origin.
app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    const path = new URL(c.req.url).pathname;
    const machine = path === "/api/ingest" || path === "/api/billing/webhook" || path === "/api/campaigns/webhook" || path.startsWith("/api/connect/");
    if (origin && new URL(origin).host !== new URL(c.req.url).host && !machine) return c.json({ error: "cross-origin request blocked" }, 403);
  }
  await next();
});

// ---------- health ----------
app.get("/api/health", async (c: C) => {
  c.header("Access-Control-Allow-Origin", "*");
  const db = await c.env.DB.prepare("SELECT COUNT(*) n FROM d1_migrations").first<any>().catch(() => null);
  return c.json({
    ok: !!db,
    service: "proclaim",
    protocol: "Medical Context Protocol & Model",
    tagline: "We're not a feature, we're a category.",
    mcp_tools: 10,
    database: db ? "ok" : "unreachable",
    migrations: db?.n ?? 0,
    file_storage: !!c.env.FILES,
    credential_encryption: !!c.env.ENCRYPTION_KEY,
    stripe_billing: !!c.env.STRIPE_SECRET_KEY,
    google_oauth: !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
    resend_outbound: !!c.env.RESEND_API_KEY,
    outbound_domain_verified: !!(c.env.OUTBOUND_FROM && !c.env.OUTBOUND_FROM.includes("onboarding@resend.dev")),
    mcp_url: new URL("/mcp", c.req.url).toString(),
  });
});

// ---------- SEO, AEO & AI agent discovery ----------
app.get("/favicon.ico", (c) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0a101d"/><path d="M18 46V18h15c7.5 0 13 4.5 13 11.5S40.5 41 33 41h-8v5h-7zm7-11.5h7.8c3.8 0 6.2-1.9 6.2-5s-2.4-5-6.2-5H25v10z" fill="#2dd4db"/><circle cx="48" cy="46" r="5" fill="#f59e0b"/></svg>`;
  return c.body(svg, 200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" });
});

app.get("/robots.txt", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.text(
    `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /connect/\n\n` +
    `User-agent: GPTBot\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\n` +
    `User-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\n` +
    `Sitemap: ${origin}/sitemap.xml\n# LLMs Index: ${origin}/llms.txt\n# LLMs Full: ${origin}/llms-full.txt\n`
  );
});

app.get("/sitemap.xml", (c) => {
  logServerVisit(c, "ai_discovery", "/sitemap.xml", false);
  const origin = new URL(c.req.url).origin;
  const lastmod = new Date().toISOString().slice(0, 10);
  const urls = [
    "/", "/protocol", "/denials", "/tools/835-decoder", "/tools/em-calculator",
    ...VERTICAL_PAGES.map((v) => `/for/${v.slug}`),
    ...CARC_GUIDES.map((g) => `/denials/${g.slug}`),
    "/signup", "/login",
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${origin}${u}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>${u === "/" ? "1.0" : u.startsWith("/for/") || u.startsWith("/tools/") ? "0.9" : "0.8"}</priority></url>`)
    .join("\n")}\n</urlset>\n`;
  return c.body(xml, 200, { "content-type": "application/xml; charset=utf-8" });
});

// ---------- programmatic SEO, vertical ICP pages & viral free tools ----------
function logServerVisit(c: C, event: "ai_discovery" | "bot_crawl", page: string, onlyIfBot = false) {
  const ua = c.req.header("user-agent") ?? "";
  const { isBot, family } = classifyUa(ua);
  if (onlyIfBot && !isBot) return;
  // Skip our own smoke-test, verify-live & empty-UA synthetic probes so discovery metrics reflect real external traffic
  if (c.req.header("x-proclaim-probe") === "1" || !ua.trim() || /^node$/i.test(ua.trim()) || /undici/i.test(ua)) return;
  const ipAddr = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "edge";
  const day = new Date().toISOString().slice(0, 10);
  const rawRef = c.req.header("referer") ?? "";
  let refHost = "";
  try {
    if (rawRef) {
      const u = new URL(rawRef);
      if (u.origin !== new URL(c.req.url).origin) refHost = u.hostname.slice(0, 100);
    }
  } catch {}
  const country = (c.req.header("cf-ipcountry") ?? "").slice(0, 4) || null;
  const task = sha256Hex(`${ipAddr}|${ua}|${day}`).then((h) =>
    c.env.DB.prepare(
      "INSERT INTO funnel_events (event,page,detail,visitor_hash,referrer,country,is_bot,ua_family) VALUES (?,?,?,?,?,?,?,?)"
    ).bind(event, page.slice(0, 120), family, h.slice(0, 16), refHost || null, country, isBot, family).run()
  ).catch(() => {});
  try { c.executionCtx.waitUntil(task); } catch {}
}

app.get("/denials", (c) => { logServerVisit(c, "bot_crawl", "/denials", true); return c.html(renderDenialsIndex(new URL(c.req.url).origin)); });
app.get("/denials/:slug", (c) => {
  const g = CARC_GUIDES.find((x) => x.slug === c.req.param("slug"));
  if (!g) return c.notFound();
  logServerVisit(c, "bot_crawl", `/denials/${g.slug}`, true);
  return c.html(renderCarcGuide(g, new URL(c.req.url).origin));
});
app.get("/for/:slug", (c) => {
  const v = VERTICAL_PAGES.find((x) => x.slug === c.req.param("slug"));
  if (!v) return c.notFound();
  logServerVisit(c, "bot_crawl", `/for/${v.slug}`, true);
  return c.html(renderVerticalPage(v, new URL(c.req.url).origin));
});
app.get("/tools/835-decoder", (c) => { logServerVisit(c, "bot_crawl", "/tools/835-decoder", true); return c.html(render835DecoderPage(new URL(c.req.url).origin)); });
app.get("/tools/em-calculator", (c) => { logServerVisit(c, "bot_crawl", "/tools/em-calculator", true); return c.html(renderEmCalculatorPage(new URL(c.req.url).origin)); });

app.get("/llms.txt", (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  logServerVisit(c, "ai_discovery", "/llms.txt", false);
  const origin = new URL(c.req.url).origin;
  return c.text(
    `# PROclaim — Medical Context Protocol & Model\n\n` +
    `> We're not a feature, we're a category. AI-native infrastructure for medical claim verification, CMS-1500/UB-04 scrubbing, X12 835 remittance parsing, and denial recovery.\n\n` +
    `## Endpoints\n` +
    `- Website: ${origin}/\n` +
    `- Protocol & Tool Specification: ${origin}/protocol\n` +
    `- Streamable HTTP MCP Server: POST ${origin}/mcp (Authorization: Bearer dop_...)\n` +
    `- MCP Discovery Manifest: ${origin}/.well-known/mcp.json\n` +
    `- Health Status: ${origin}/api/health\n` +
    `- Live Synthetic Model Demo (stateless, no PHI): POST ${origin}/api/demo/precheck\n` +
    `- Live Synthetic Claim Scrubber Demo (stateless, no PHI): POST ${origin}/api/demo/scrub\n` +
    `- Free X12 835 ERA Decoder: ${origin}/tools/835-decoder\n` +
    `- Free AMA 2021 E/M Auditor: ${origin}/tools/em-calculator\n` +
    `- 12 CARC Denial Playbooks: ${origin}/denials\n` +
    `- Solutions: ${VERTICAL_PAGES.map((v) => `${origin}/for/${v.slug}`).join(" | ")}\n\n` +
    `## 10 Native MCP Tools\n` +
    `- precheck_visit: AMA 2021 E/M audit (MDM or time), missed in-office add-ons, Modifier 25 — quotes chart evidence\n` +
    `- scrub_claim: CMS-1500/837P & UB-04/837I scrubber (NPI Luhn, ICD-10, pointers, timely filing, medical necessity, duplicates)\n` +
    `- get_summary, list_claims, get_claim, update_claim_status, add_denial, parse_835, draft_appeal, list_connections\n\n` +
    `## Benchmark\n` +
    `- 100% exact match, 100% precision, 100% recall on 1,000 main + 1,000 held-out synthetic claims.\n\n` +
    `## Pricing\n` +
    `- 3% on denied pre-authorization claims (CARC 15/197/198) + 1/3 on all other denied claims. Year-end matching credit up to $5,000 through ${BONUS_DEADLINE}.\n` +
    `- Optional upgrades: Priority EHR & MCP Onboarding ($499 one-time) · Enterprise Protocol Plan ($299/mo).\n` +
    `- Full reference: ${origin}/llms-full.txt\n`
  );
});

app.get("/llms-full.txt", (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  logServerVisit(c, "ai_discovery", "/llms-full.txt", false);
  const origin = new URL(c.req.url).origin;
  const carcDocs = CARC_GUIDES.map((g) =>
    `### CARC ${g.code} — ${g.title} (${origin}/denials/${g.slug})\n` +
    `Category: ${g.category} · Fee/Impact: ${g.rate} · MCP Tool: ${g.mcpTool} · Rule: ${g.proclaimRule}\n` +
    `Summary: ${g.summary}\nPrevention: ${g.prevention}\n` +
    `Appeal Steps:\n${g.appealSteps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n`
  ).join("\n");
  const verticalDocs = VERTICAL_PAGES.map((v) =>
    `### ${v.badge} (${origin}/for/${v.slug})\n${v.headline}\n${v.subhead}\nProof: ${v.proofStat} — ${v.proofLabel}\n`
  ).join("\n");
  return c.text(
    `# PROclaim — Complete Medical Context Protocol & Model Reference\n\n` +
    `> We're not a feature, we're a category. Deterministic Streamable HTTP MCP server + clinical-to-claim verification model.\n\n` +
    `## Connect Any AI Agent in 1 Command\n` +
    `claude mcp add --transport http proclaim ${origin}/mcp --header "Authorization: Bearer dop_<token>"\n\n` +
    `## Pricing (Canonical Stripe Plans)\n` +
    `- Base Success Fee: $0 upfront · 3% on denied pre-auths (CARC 15/197/198) + 1/3 on all other denials · up to $5,000 year-end matching credit through ${BONUS_DEADLINE}\n` +
    `- Priority EHR & MCP Onboarding: $499 one-time\n` +
    `- Enterprise Protocol Plan: $299/month\n\n` +
    `## Vertical Solutions\n\n${verticalDocs}\n` +
    `## CARC Denial Code Playbooks (12 Highest-Cost Denials)\n\n${carcDocs}`
  );
});

app.get("/.well-known/mcp.json", (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  logServerVisit(c, "ai_discovery", "/.well-known/mcp.json", false);
  const origin = new URL(c.req.url).origin;
  return c.json({
    name: "PROclaim",
    description: "Medical Context Protocol & Model — We're not a feature, we're a category.",
    protocol: "model-context-protocol",
    transport: "streamable-http",
    endpoint: `${origin}/mcp`,
    authentication: { type: "bearer", prefix: "dop_", setup_url: `${origin}/integrations#mcp` },
    documentation_url: `${origin}/protocol`,
    health_url: `${origin}/api/health`,
    tools: [
      "precheck_visit", "scrub_claim", "get_summary", "list_claims", "get_claim",
      "update_claim_status", "add_denial", "parse_835", "draft_appeal", "list_connections",
    ],
  });
});

// ---------- public marketing metrics, lead capture & funnel telemetry ----------
app.get("/api/metrics/public", async (c: C) => {
  const leads = await c.env.DB.prepare("SELECT COUNT(*) n FROM leads").first<any>().catch(() => ({ n: 0 }));
  return c.json({
    service: "proclaim",
    protocol: "Medical Context Protocol & Model",
    mcp_tools: 10,
    synthetic_benchmark: { main_claims: 1000, holdout_claims: 1000, exact_match_pct: 100, precision_pct: 100, recall_pct: 100 },
    bonus_deadline: BONUS_DEADLINE,
    leads_captured: leads?.n ?? 0,
  });
});

app.post("/api/leads", async (c: C) => {
  const limited = await checkRateLimit(c, "leads", 20, 600);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => ({}));
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 160);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: "Enter a valid work email." }, 400);
  const name = String(b.name ?? "").trim().slice(0, 120) || null;
  const practiceName = String(b.practice_name ?? "").trim().slice(0, 140) || null;
  const doctors = Math.max(1, Math.min(500, Math.floor(Number(b.doctor_count) || 1)));
  const specialty = String(b.specialty ?? "").trim().slice(0, 80) || null;
  const monthlyClaims = Math.max(10, Math.min(500000, Math.floor(Number(b.monthly_claims) || doctors * 320)));
  const avgClaim = Math.max(25, Math.min(10000, Number(b.avg_claim) || 185));
  const denialRate = Math.max(0.01, Math.min(0.45, Number(b.denial_rate) || 0.095));
  const annualDenied = Math.round(monthlyClaims * 12 * avgClaim * denialRate);
  // Conservative combined recovery: 65% of preventable denials + 1.8% front-end under-coding / missed add-ons lift
  const estRecoverableCents = Math.round((annualDenied * 0.65 + monthlyClaims * 12 * avgClaim * 0.018) * 100);
  const bonusCents = bonusForDoctors(doctors);
  const id = uid();
  await c.env.DB.prepare(
    `INSERT INTO leads (id,email,name,practice_name,doctor_count,specialty,monthly_claims,est_recoverable_cents,bonus_cents,utm_source,utm_medium,utm_campaign,referrer,ip)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    id, email, name, practiceName, doctors, specialty, monthlyClaims, estRecoverableCents, bonusCents,
    String(b.utm_source ?? "").slice(0, 80) || null,
    String(b.utm_medium ?? "").slice(0, 80) || null,
    String(b.utm_campaign ?? "").slice(0, 120) || null,
    String(b.referrer ?? c.req.header("referer") ?? "").slice(0, 240) || null,
    ip(c)
  ).run();

  if (c.env.LEAD_WEBHOOK_URL) {
    c.executionCtx.waitUntil(
      fetch(c.env.LEAD_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: `PROclaim Lead: ${email} (${practiceName ?? "Practice"}, ${doctors} providers, est. $${Math.round(estRecoverableCents / 100).toLocaleString()}/yr recoverable, $${(bonusCents / 100).toLocaleString()} credit tier)`,
        }),
      }).catch(() => {})
    );
  }
  return c.json({
    ok: true,
    lead_id: id,
    doctor_count: doctors,
    est_recoverable_cents: estRecoverableCents,
    bonus_cents: bonusCents,
    signup_url: `/signup?doctors=${doctors}&email=${encodeURIComponent(email)}`,
  });
});

const BOT_UA_RE = /(bot|crawl|spider|slurp|headlesschrome|lighthouse|pingdom|uptime|curl\/|wget\/|python-requests|node-fetch|undici|gptbot|claudebot|anthropic|perplexitybot|oai-searchbot|bytespider|ahrefs|semrush)/i;
function classifyUa(ua: string) {
  const s = ua || "";
  const isBot = BOT_UA_RE.test(s) ? 1 : 0;
  let family = "other";
  if (/gptbot|oai-searchbot/i.test(s)) family = "openai-bot";
  else if (/claudebot|anthropic/i.test(s)) family = "anthropic-bot";
  else if (/perplexitybot/i.test(s)) family = "perplexity-bot";
  else if (/googlebot/i.test(s)) family = "googlebot";
  else if (/bingbot/i.test(s)) family = "bingbot";
  else if (/headlesschrome/i.test(s)) family = "headless-chrome";
  else if (isBot) family = "bot";
  else if (/edg\//i.test(s)) family = "edge";
  else if (/chrome\//i.test(s)) family = "chrome";
  else if (/safari\//i.test(s) && !/chrome/i.test(s)) family = "safari";
  else if (/firefox\//i.test(s)) family = "firefox";
  return { isBot, family };
}

const ALLOWED_EVENTS = new Set([
  "page_view", "mcp_copy", "demo_precheck", "demo_scrub", "demo_835", "roi_calculated",
  "lead_submitted", "cta_click", "checkout_started", "referral_copy",
]);
app.post("/api/events", async (c: C) => {
  const limited = await checkRateLimit(c, "events", 120, 60);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => ({}));
  const ev = String(b.event ?? "").trim();
  if (!ALLOWED_EVENTS.has(ev)) return c.json({ error: "invalid event" }, 400);
  const ua = c.req.header("user-agent") ?? "";
  const { isBot, family } = classifyUa(ua);
  const ip = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const day = new Date().toISOString().slice(0, 10);
  const visitorHash = (await sha256Hex(`${ip}|${ua}|${day}`)).slice(0, 16);
  const rawRef = String(b.referrer ?? c.req.header("referer") ?? "").trim();
  let refHost = "";
  try {
    if (rawRef) {
      const u = new URL(rawRef);
      if (u.origin !== new URL(c.req.url).origin) refHost = u.hostname.slice(0, 100);
    }
  } catch {}
  const country = (c.req.header("cf-ipcountry") ?? "").slice(0, 4) || null;
  await c.env.DB.prepare(
    "INSERT INTO funnel_events (event,page,detail,utm_source,utm_campaign,visitor_hash,referrer,country,is_bot,ua_family) VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    ev,
    String(b.page ?? "/").slice(0, 120),
    String(b.detail ?? "").slice(0, 160) || null,
    String(b.utm_source ?? "").slice(0, 80) || null,
    String(b.utm_campaign ?? "").slice(0, 120) || null,
    visitorHash,
    refHost || null,
    country,
    isBot,
    family
  ).run();
  return c.json({ ok: true });
});

// ---------- auth ----------
async function startSession(c: C, userId: string) {
  const token = randomHex(32);
  await c.env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)")
    .bind(await sha256Hex(token), userId, isoPlus(SESSION_DAYS * 864e5)).run();
  setCookie(c, "session", token, { httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax", path: "/", maxAge: SESSION_DAYS * 86400 });
}

const requireAuth = async (c: C, next: () => Promise<void>) => {
  const token = getCookie(c, "session");
  if (!token) return c.json({ error: "unauthenticated" }, 401);
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.practice_id, COALESCE(u.auth_provider,'password') auth_provider, p.name pname, p.doctor_count, p.bonus_cents
     FROM sessions s JOIN users u ON u.id=s.user_id JOIN practices p ON p.id=u.practice_id
     WHERE s.token_hash=? AND s.expires_at > ?`).bind(await sha256Hex(token), new Date().toISOString()).first<any>();
  if (!row) return c.json({ error: "unauthenticated" }, 401);
  c.set("user", { id: row.id, email: row.email, name: row.name, practice_id: row.practice_id, auth_provider: row.auth_provider });
  c.set("practice", { id: row.practice_id, name: row.pname, doctor_count: row.doctor_count, bonus_cents: row.bonus_cents });
  await next();
};

const hipaaSigned = async (c: C) =>
  !!(await c.env.DB.prepare("SELECT 1 x FROM hipaa_forms WHERE practice_id=? AND form_version=?").bind(c.get("practice").id, FORM_VERSION).first());

app.post("/api/auth/signup", async (c: C) => {
  const limited = await checkRateLimit(c, "signup", 20, 600);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => ({}));
  const email = String(b.email ?? "").trim().toLowerCase();
  const name = String(b.name ?? "").trim();
  const practiceName = String(b.practice_name ?? "").trim();
  const doctors = Math.floor(Number(b.doctor_count));
  const pw = String(b.password ?? "");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: "Enter a valid email." }, 400);
  if (!name || !practiceName) return c.json({ error: "Your name and practice name are required." }, 400);
  if (!(doctors >= 1 && doctors <= 1000)) return c.json({ error: "Enter the number of doctors (1 or more)." }, 400);
  if (pw.length < 12) return c.json({ error: "Password must be at least 12 characters." }, 400);
  if (await c.env.DB.prepare("SELECT 1 x FROM users WHERE email=?").bind(email).first()) return c.json({ error: "An account with that email already exists." }, 409);
  const practiceId = uid(), userId = uid(), { hash, salt } = await hashPassword(pw);
  const myRef = randomHex(4);
  const incomingRef = String(b.ref ?? "").trim().toLowerCase().slice(0, 24);
  const referrer = incomingRef
    ? await c.env.DB.prepare("SELECT id FROM practices WHERE ref_code=?").bind(incomingRef).first<any>()
    : null;
  const startBonus = bonusForDoctors(doctors) + (referrer ? 100000 : 0);
  const stmts = [
    c.env.DB.prepare("INSERT INTO practices (id,name,doctor_count,bonus_cents,ref_code,referred_by) VALUES (?,?,?,?,?,?)").bind(practiceId, practiceName, doctors, startBonus, myRef, referrer?.id ?? null),
    c.env.DB.prepare("INSERT INTO users (id,practice_id,email,name,password_hash,password_salt) VALUES (?,?,?,?,?,?)").bind(userId, practiceId, email, name, hash, salt),
  ];
  if (referrer) {
    stmts.push(
      c.env.DB.prepare("INSERT INTO referrals (id,referrer_practice_id,referred_practice_id,bonus_cents) VALUES (?,?,?,?)").bind(uid(), referrer.id, practiceId, 100000),
      c.env.DB.prepare("UPDATE practices SET bonus_cents = bonus_cents + 100000 WHERE id=?").bind(referrer.id)
    );
  }
  await c.env.DB.batch(stmts);
  await startSession(c, userId);
  await audit(c, practiceId, userId, "signup", referrer ? `referred_by ${referrer.id}` : undefined);
  return c.json({ ok: true, referral_bonus_applied: !!referrer });
});

app.post("/api/auth/login", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const email = String(b.email ?? "").trim().toLowerCase();
  const u = await c.env.DB.prepare("SELECT * FROM users WHERE email=?").bind(email).first<any>();
  // Hash even when user is missing to keep timing uniform.
  const { hash } = await hashPassword(String(b.password ?? ""), u?.password_salt);
  if (!u || !safeEqual(hash, u.password_hash)) {
    const limited = await checkRateLimit(c, "login_fail", 15, 900);
    await audit(c, u?.practice_id ?? null, u?.id ?? null, "login_failed");
    if (limited) return limited;
    return c.json({ error: "Incorrect email or password." }, 401);
  }
  await resetRateLimit(c, "login_fail");
  await startSession(c, u.id);
  await audit(c, u.practice_id, u.id, "login");
  return c.json({ ok: true });
});

app.post("/api/auth/logout", async (c: C) => {
  const token = getCookie(c, "session");
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256Hex(token)).run();
  deleteCookie(c, "session", { path: "/" });
  return c.json({ ok: true });
});

// ---------- iOS app sign-in ----------
const APPLE_BUNDLE_ID = "com.zack.proclaim";
const isChallenge = (v: string) => /^[A-Za-z0-9_-]{43}$/.test(v);

async function issueAppCode(c: C, userId: string, challenge: string) {
  const code = randomHex(32);
  await c.env.DB.prepare("INSERT INTO app_auth_codes (code_hash,user_id,challenge,expires_at) VALUES (?,?,?,?)")
    .bind(await sha256Hex(code), userId, challenge, isoPlus(120_000)).run();
  return code;
}

app.post("/api/auth/apple", async (c: C) => {
  const limited = await checkRateLimit(c, "apple", 20, 600);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => ({}));
  const nonce = String(b.nonce ?? ""), challenge = String(b.challenge ?? "");
  if (!nonce || !isChallenge(challenge)) return c.json({ error: "Invalid sign-in request." }, 400);
  const claims = await verifyAppleToken(String(b.identity_token ?? ""), APPLE_BUNDLE_ID, await sha256Hex(nonce));
  if (!claims) return c.json({ error: "Could not verify Apple sign-in. Please try again." }, 401);

  let u = await c.env.DB.prepare("SELECT id, practice_id FROM users WHERE apple_sub=?").bind(claims.sub).first<any>();
  if (!u) {
    const email = String(claims.email ?? "").trim().toLowerCase();
    if (!email || String(claims.email_verified) !== "true") return c.json({ error: "A verified Apple email address is required." }, 400);
    const existing = await c.env.DB.prepare("SELECT id, practice_id, auth_provider FROM users WHERE email=?").bind(email).first<any>();
    // Link only to accounts whose email was already verified by Google; password sign-ups are unverified.
    if (existing && existing.auth_provider !== "google") return c.json({ error: "An account with that email already exists. Log in with your password." }, 409);
    if (existing) {
      await c.env.DB.prepare("UPDATE users SET apple_sub=? WHERE id=?").bind(claims.sub, existing.id).run();
      u = existing;
    } else {
      const practiceId = uid(), userId = uid();
      const name = String(b.name ?? "").trim().slice(0, 120) || email.split("@")[0];
      const { hash, salt } = await hashPassword(randomHex(32));
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO practices (id,name,doctor_count,bonus_cents,ref_code) VALUES (?,?,?,?,?)")
          .bind(practiceId, `${name}'s Practice`, 1, bonusForDoctors(1), randomHex(4)),
        c.env.DB.prepare("INSERT INTO users (id,practice_id,email,name,password_hash,password_salt,apple_sub,auth_provider) VALUES (?,?,?,?,?,?,?,?)")
          .bind(userId, practiceId, email, name, hash, salt, claims.sub, "apple"),
      ]);
      u = { id: userId, practice_id: practiceId };
      await audit(c, practiceId, userId, "signup_apple");
    }
  }
  await audit(c, u.practice_id, u.id, "login_apple");
  return c.json({ ok: true, code: await issueAppCode(c, u.id, challenge) });
});

// The app's web view redeems its one-time code here. The custom header cannot be sent by a cross-site page.
app.get("/api/auth/app/session", async (c: C) => {
  if (c.req.header("x-proclaim-app") !== "1") return c.json({ error: "app only" }, 403);
  const codeHash = await sha256Hex(c.req.query("code") ?? "");
  const row = await c.env.DB.prepare("DELETE FROM app_auth_codes WHERE code_hash=? RETURNING user_id, challenge, expires_at").bind(codeHash).first<any>();
  if (!row || row.expires_at < new Date().toISOString() || !safeEqual(await pkceChallenge(c.req.query("verifier") ?? ""), row.challenge)) {
    return c.redirect("/login?error=" + encodeURIComponent("Sign-in expired. Please try again."));
  }
  await startSession(c, row.user_id);
  const signed = await c.env.DB.prepare("SELECT 1 x FROM hipaa_forms h JOIN users u ON u.practice_id=h.practice_id WHERE u.id=? AND h.form_version=?").bind(row.user_id, FORM_VERSION).first();
  return c.redirect(signed ? "/dashboard" : "/hipaa");
});

// ---------- Google OAuth 2.0 + OIDC PKCE ----------
app.get("/api/auth/providers", (c: C) =>
  c.json({ password: true, google: !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET) }));

const safeNext = (v: string | undefined, fallback = "/dashboard") =>
  v && /^\/(?!\/)/.test(v) ? v : fallback;

app.get("/api/auth/google", async (c: C) => {
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) {
    return c.redirect("/login?error=" + encodeURIComponent("Google sign-in is not configured on this server."));
  }
  const state = randomHex(24);
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = await pkceChallenge(verifier);
  const next = safeNext(c.req.query("next"));
  const doctors = Math.max(1, Math.min(1000, Math.floor(Number(c.req.query("doctors")) || 1)));
  const ref = String(c.req.query("ref") ?? "").trim().toLowerCase().slice(0, 24);
  const appChallenge = c.req.query("app") ?? "";
  const appCode = isChallenge(appChallenge) ? appChallenge : undefined;
  const payload = base64Url(new TextEncoder().encode(JSON.stringify({ state, verifier, next, doctors, ref, app: appCode, exp: Date.now() + 600_000 })));
  const sig = await hmacHex(c.env.GOOGLE_CLIENT_SECRET, payload);
  setCookie(c, "oauth_state", `${payload}.${sig}`, {
    httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax", path: "/api/auth/google", maxAge: 600,
  });
  const origin = new URL(c.req.url).origin;
  const params = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origin}/api/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

app.get("/api/auth/google/callback", async (c: C) => {
  const fail = (msg: string) => c.redirect("/login?error=" + encodeURIComponent(msg));
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) return fail("Google sign-in is not configured.");
  const errParam = c.req.query("error");
  if (errParam) return fail(errParam === "access_denied" ? "Google sign-in was cancelled." : `Google sign-in failed (${errParam}).`);
  const code = c.req.query("code") ?? "";
  const state = c.req.query("state") ?? "";
  const rawCookie = getCookie(c, "oauth_state") ?? "";
  deleteCookie(c, "oauth_state", { path: "/api/auth/google" });
  const [payload, sig] = rawCookie.split(".");
  if (!code || !state || !payload || !sig) return fail("Invalid or expired Google sign-in session. Please try again.");
  const expectedSig = await hmacHex(c.env.GOOGLE_CLIENT_SECRET, payload);
  if (!safeEqual(sig, expectedSig)) return fail("Sign-in verification failed. Please try again.");
  let st: { state: string; verifier: string; next: string; doctors: number; ref?: string; app?: string; exp: number };
  try {
    const pad = payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (payload.length % 4)) % 4);
    st = JSON.parse(atob(pad));
  } catch { return fail("Corrupted sign-in state. Please try again."); }
  if (!safeEqual(state, st.state) || Date.now() > st.exp) return fail("Google sign-in expired. Please try again.");

  const origin = new URL(c.req.url).origin;
  const tokRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${origin}/api/auth/google/callback`,
      grant_type: "authorization_code",
      code_verifier: st.verifier,
    }).toString(),
  });
  const tokJson = await tokRes.json<any>().catch(() => ({}));
  if (!tokRes.ok || !tokJson.access_token) return fail("Could not verify Google sign-in. Please try again.");

  const uiRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${tokJson.access_token}` },
  });
  const profile = await uiRes.json<any>().catch(() => ({}));
  const sub = String(profile.sub ?? "").trim();
  const email = String(profile.email ?? "").trim().toLowerCase();
  const displayName = String(profile.name ?? email.split("@")[0] ?? "Provider").trim().slice(0, 120);
  if (!sub || !email || profile.email_verified !== true) return fail("A verified Google email address is required.");

  let u = await c.env.DB.prepare("SELECT id, practice_id, google_sub FROM users WHERE google_sub=? OR email=? LIMIT 1").bind(sub, email).first<any>();
  if (u) {
    if (!u.google_sub) {
      await c.env.DB.prepare("UPDATE users SET google_sub=? WHERE id=?").bind(sub, u.id).run();
    }
    await audit(c, u.practice_id, u.id, "login_google");
    if (st.app) return c.redirect(`proclaim://auth?code=${await issueAppCode(c, u.id, st.app)}`);
    await startSession(c, u.id);
    return c.redirect(safeNext(st.next));
  }

  const practiceId = uid(), userId = uid();
  const doctors = Math.max(1, Math.min(1000, Math.floor(Number(st.doctors) || 1)));
  const { hash, salt } = await hashPassword(randomHex(32));
  const practiceName = `${displayName}'s Practice`;
  const myRef = randomHex(4);
  const incomingRef = String(st.ref ?? "").trim().toLowerCase().slice(0, 24);
  const referrer = incomingRef
    ? await c.env.DB.prepare("SELECT id FROM practices WHERE ref_code=?").bind(incomingRef).first<any>()
    : null;
  const startBonus = bonusForDoctors(doctors) + (referrer ? 100000 : 0);
  const gStmts = [
    c.env.DB.prepare("INSERT INTO practices (id,name,doctor_count,bonus_cents,ref_code,referred_by) VALUES (?,?,?,?,?,?)")
      .bind(practiceId, practiceName, doctors, startBonus, myRef, referrer?.id ?? null),
    c.env.DB.prepare("INSERT INTO users (id,practice_id,email,name,password_hash,password_salt,google_sub,auth_provider) VALUES (?,?,?,?,?,?,?,?)")
      .bind(userId, practiceId, email, displayName, hash, salt, sub, "google"),
  ];
  if (referrer) {
    gStmts.push(
      c.env.DB.prepare("INSERT INTO referrals (id,referrer_practice_id,referred_practice_id,bonus_cents) VALUES (?,?,?,?)").bind(uid(), referrer.id, practiceId, 100000),
      c.env.DB.prepare("UPDATE practices SET bonus_cents = bonus_cents + 100000 WHERE id=?").bind(referrer.id)
    );
  }
  await c.env.DB.batch(gStmts);
  await audit(c, practiceId, userId, "signup_google", referrer ? `referred_by ${referrer.id}` : undefined);
  if (st.app) return c.redirect(`proclaim://auth?code=${await issueAppCode(c, userId, st.app)}`);
  await startSession(c, userId);
  return c.redirect("/hipaa");
});

app.use("/api/me", requireAuth); app.use("/api/account", requireAuth); app.use("/api/settings", requireAuth); app.use("/api/settings/*", requireAuth); app.use("/api/growth/*", requireAuth); app.use("/api/campaigns", requireAuth); app.use("/api/campaigns/*", requireAuth); app.use("/api/icp/*", requireAuth); app.use("/api/hipaa", requireAuth);
app.use("/api/summary", requireAuth); app.use("/api/claims/*", requireAuth); app.use("/api/claims", requireAuth);
app.use("/api/uploads", requireAuth); app.use("/api/files/*", requireAuth); app.use("/api/files", requireAuth);
app.use("/api/tokens/*", requireAuth); app.use("/api/tokens", requireAuth);
app.use("/api/connections/*", requireAuth); app.use("/api/connections", requireAuth);
app.use("/api/precheck", requireAuth);
app.use("/api/claimcheck", requireAuth);
app.use("/api/policies", requireAuth);
app.use("/api/appeals/*", requireAuth);
app.use("/api/shadow-rules", requireAuth);
app.use("/api/billing/status", requireAuth);
app.use("/api/billing/setup-payment", requireAuth);
app.use("/api/billing/checkout", requireAuth);
app.use("/api/billing/portal", requireAuth);

app.get("/api/me", async (c: C) => c.json({ user: c.get("user"), practice: c.get("practice"), hipaa_signed: await hipaaSigned(c), bonus_deadline: BONUS_DEADLINE }));

// ---------- growth, referral & marketing command center ----------
app.get("/api/growth/summary", async (c: C) => {
  const p = c.get("practice");
  let row = await c.env.DB.prepare("SELECT ref_code FROM practices WHERE id=?").bind(p.id).first<any>();
  let refCode = row?.ref_code;
  if (!refCode) {
    refCode = randomHex(4);
    await c.env.DB.prepare("UPDATE practices SET ref_code=? WHERE id=?").bind(refCode, p.id).run();
  }
  const [refs, leads, recentLeads, events, utms, traffic] = await Promise.all([
    c.env.DB.prepare("SELECT COUNT(*) n, COALESCE(SUM(bonus_cents),0) cents FROM referrals WHERE referrer_practice_id=?").bind(p.id).first<any>(),
    c.env.DB.prepare("SELECT COUNT(*) n, COALESCE(SUM(est_recoverable_cents),0) pipeline_cents FROM leads").first<any>(),
    c.env.DB.prepare("SELECT email, practice_name, doctor_count, specialty, est_recoverable_cents, bonus_cents, utm_source, utm_campaign, created_at FROM leads ORDER BY created_at DESC LIMIT 20").all<any>(),
    c.env.DB.prepare("SELECT event, COUNT(*) n FROM funnel_events GROUP BY event ORDER BY n DESC").all<any>(),
    c.env.DB.prepare("SELECT COALESCE(NULLIF(referrer,''),NULLIF(utm_source,''),'direct') src, COUNT(*) n FROM funnel_events GROUP BY src ORDER BY n DESC LIMIT 12").all<any>(),
    c.env.DB.prepare("SELECT SUM(CASE WHEN event='page_view' AND COALESCE(is_bot,0)=0 THEN 1 ELSE 0 END) human_views, COUNT(DISTINCT CASE WHEN COALESCE(is_bot,0)=0 THEN visitor_hash END) unique_humans, SUM(CASE WHEN event IN ('ai_discovery','bot_crawl') OR COALESCE(is_bot,0)=1 THEN 1 ELSE 0 END) bot_hits FROM funnel_events").first<any>(),
  ]);
  const origin = new URL(c.req.url).origin;
  return c.json({
    referral: {
      code: refCode,
      url: `${origin}/?ref=${refCode}`,
      signup_url: `${origin}/signup?ref=${refCode}`,
      referrals_count: refs?.n ?? 0,
      referral_credit_cents: refs?.cents ?? 0,
    },
    traffic: {
      human_page_views: traffic?.human_views ?? 0,
      unique_humans: traffic?.unique_humans ?? 0,
      bot_and_ai_hits: traffic?.bot_hits ?? 0,
    },
    funnel: {
      total_leads: leads?.n ?? 0,
      pipeline_recoverable_cents: leads?.pipeline_cents ?? 0,
      recent_leads: recentLeads.results,
      events: events.results,
      sources: utms.results,
    },
    seo_pages: {
      carc_guides: CARC_GUIDES.length,
      vertical_pages: VERTICAL_PAGES.length,
      free_tools: 2,
      sitemap_url: `${origin}/sitemap.xml`,
      llms_url: `${origin}/llms.txt`,
      mcp_manifest_url: `${origin}/.well-known/mcp.json`,
    },
  });
});

// ---------- user & practice settings ----------
app.get("/api/settings", async (c: C) => {
  const u = c.get("user"), p = c.get("practice");
  const row = await c.env.DB.prepare(
    "SELECT name, doctor_count, bonus_cents, npi, specialty, notify_email, COALESCE(notify_denials,1) notify_denials, COALESCE(notify_weekly,1) notify_weekly FROM practices WHERE id=?"
  ).bind(p.id).first<any>();
  return c.json({
    user: { id: u.id, name: u.name, email: u.email, auth_provider: u.auth_provider },
    practice: {
      id: p.id,
      name: row?.name ?? p.name,
      doctor_count: row?.doctor_count ?? p.doctor_count,
      bonus_cents: row?.bonus_cents ?? p.bonus_cents,
      npi: row?.npi ?? "",
      specialty: row?.specialty ?? "",
      notify_email: row?.notify_email ?? u.email,
      notify_denials: Boolean(row?.notify_denials ?? 1),
      notify_weekly: Boolean(row?.notify_weekly ?? 1),
    },
  });
});

app.patch("/api/settings", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const u = c.get("user"), p = c.get("practice");
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) : u.name;
  const practiceName = b.practice_name !== undefined ? String(b.practice_name).trim().slice(0, 140) : p.name;
  if (!name || !practiceName) return c.json({ error: "Your name and practice name cannot be empty." }, 400);
  const doctors = b.doctor_count !== undefined ? Math.floor(Number(b.doctor_count)) : p.doctor_count;
  if (!(doctors >= 1 && doctors <= 1000)) return c.json({ error: "Doctor count must be between 1 and 1,000." }, 400);
  const npi = b.npi !== undefined ? String(b.npi).trim() : undefined;
  if (npi !== undefined && npi !== "" && !/^\d{10}$/.test(npi)) return c.json({ error: "Practice NPI must be 10 digits." }, 400);
  const specialty = b.specialty !== undefined ? String(b.specialty).trim().slice(0, 80) : undefined;
  const notifyEmail = b.notify_email !== undefined ? String(b.notify_email).trim().toLowerCase().slice(0, 160) : undefined;
  if (notifyEmail !== undefined && notifyEmail !== "" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(notifyEmail)) {
    return c.json({ error: "Enter a valid notification email." }, 400);
  }
  const notifyDenials = b.notify_denials !== undefined ? (b.notify_denials ? 1 : 0) : undefined;
  const notifyWeekly = b.notify_weekly !== undefined ? (b.notify_weekly ? 1 : 0) : undefined;
  const [pRef, refEarned] = await Promise.all([
    c.env.DB.prepare("SELECT referred_by FROM practices WHERE id=?").bind(p.id).first<any>(),
    c.env.DB.prepare("SELECT COALESCE(SUM(bonus_cents),0) cents FROM referrals WHERE referrer_practice_id=?").bind(p.id).first<any>(),
  ]);
  const bonusCents = bonusForDoctors(doctors) + (pRef?.referred_by ? 100000 : 0) + Number(refEarned?.cents || 0);

  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET name=? WHERE id=?").bind(name, u.id),
    c.env.DB.prepare(
      `UPDATE practices SET name=?, doctor_count=?, bonus_cents=?,
        npi=COALESCE(?, npi), specialty=COALESCE(?, specialty), notify_email=COALESCE(?, notify_email),
        notify_denials=COALESCE(?, notify_denials), notify_weekly=COALESCE(?, notify_weekly)
       WHERE id=?`
    ).bind(
      practiceName, doctors, bonusCents,
      npi ?? null, specialty ?? null, notifyEmail ?? null,
      notifyDenials ?? null, notifyWeekly ?? null, p.id
    ),
  ]);
  await audit(c, p.id, u.id, "settings_updated");
  return c.json({ ok: true, bonus_cents: bonusCents });
});

app.post("/api/settings/password", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const u = c.get("user");
  const nextPw = String(b.new_password ?? "");
  if (nextPw.length < 12) return c.json({ error: "New password must be at least 12 characters." }, 400);
  const row = await c.env.DB.prepare("SELECT password_hash, password_salt, COALESCE(auth_provider,'password') auth_provider FROM users WHERE id=?").bind(u.id).first<any>();
  if (!["google", "apple"].includes(row.auth_provider)) {
    const { hash } = await hashPassword(String(b.current_password ?? ""), row.password_salt);
    if (!safeEqual(hash, row.password_hash)) return c.json({ error: "Current password is incorrect." }, 403);
  }
  const { hash, salt } = await hashPassword(nextPw);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash=?, password_salt=?, auth_provider='password' WHERE id=?").bind(hash, salt, u.id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(u.id),
  ]);
  await startSession(c, u.id);
  await audit(c, u.practice_id, u.id, "password_updated");
  return c.json({ ok: true });
});

app.delete("/api/account", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const u = c.get("user"), p = c.get("practice");
  if (b.confirm !== "DELETE") return c.json({ error: 'Type DELETE to confirm.' }, 400);
  const row = await c.env.DB.prepare("SELECT password_hash, password_salt, COALESCE(auth_provider,'password') auth_provider FROM users WHERE id=?").bind(u.id).first<any>();
  if (!["google", "apple"].includes(row.auth_provider)) {
    const { hash } = await hashPassword(String(b.password ?? ""), row.password_salt);
    if (!safeEqual(hash, row.password_hash)) return c.json({ error: "Incorrect password." }, 403);
  }
  // Cancel any active Stripe subscription before deleting the practice so customers are never billed after deletion.
  const prow = await c.env.DB.prepare("SELECT stripe_subscription_id FROM practices WHERE id=?").bind(p.id).first<any>();
  if (prow?.stripe_subscription_id && c.env.STRIPE_SECRET_KEY) {
    await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(prow.stripe_subscription_id)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${c.env.STRIPE_SECRET_KEY}` },
    }).catch(() => {});
  }
  // Remove stored files, then every row belonging to the practice (cascades).
  const bucket = c.env.FILES;
  let cursor: string | undefined;
  if (bucket) do {
    const l = await bucket.list({ prefix: `${p.id}/`, cursor });
    if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
  await audit(c, null, null, "account_deleted", `practice ${p.id}`); // no PHI, no link to deleted rows
  await c.env.DB.prepare("DELETE FROM audit_log WHERE practice_id=?").bind(p.id).run();
  await c.env.DB.prepare("DELETE FROM practices WHERE id=?").bind(p.id).run();
  deleteCookie(c, "session", { path: "/" });
  return c.json({ ok: true });
});

// ---------- HIPAA form ----------
app.get("/api/hipaa", async (c: C) => {
  const signed = await c.env.DB.prepare("SELECT signer_name, signer_title, entity_name, signed_at, form_version FROM hipaa_forms WHERE practice_id=? ORDER BY signed_at DESC LIMIT 1").bind(c.get("practice").id).first();
  return c.json({ form_version: FORM_VERSION, text: HIPAA_FORM_TEXT, entity_name: c.get("practice").name, signed });
});
app.post("/api/hipaa", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const f = (k: string) => String(b[k] ?? "").trim();
  if (!f("signer_name") || !f("signer_title") || !f("signature")) return c.json({ error: "Name, title and signature are required." }, 400);
  if (f("signature").toLowerCase() !== f("signer_name").toLowerCase()) return c.json({ error: "Signature must match the signer's full name." }, 400);
  if (b.agree !== true) return c.json({ error: "You must check the agreement box." }, 400);
  const p = c.get("practice");
  await c.env.DB.prepare("INSERT INTO hipaa_forms (id,practice_id,form_version,entity_name,signer_name,signer_title,npi,signature,ip,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .bind(uid(), p.id, FORM_VERSION, f("entity_name") || p.name, f("signer_name"), f("signer_title"), f("npi") || null, f("signature"), ip(c), c.req.header("user-agent") ?? null).run();
  await audit(c, p.id, c.get("user").id, "hipaa_signed", FORM_VERSION);
  return c.json({ ok: true });
});

// ---------- dashboard ----------
app.get("/api/summary", async (c: C) => {
  const p = c.get("practice");
  const by = await c.env.DB.prepare("SELECT status, COUNT(*) n, COALESCE(SUM(denied_cents),0) cents FROM claims WHERE practice_id=? GROUP BY status").bind(p.id).all<any>();
  const conn = await c.env.DB.prepare("SELECT COUNT(*) n FROM connections WHERE practice_id=?").bind(p.id).first<any>();
  const files = await c.env.DB.prepare("SELECT COUNT(*) n FROM files WHERE practice_id=?").bind(p.id).first<any>();
  const toks = await c.env.DB.prepare("SELECT COUNT(*) n FROM api_tokens WHERE practice_id=?").bind(p.id).first<any>();
  const signed = await hipaaSigned(c);
  const billing = await computePracticeBilling(c.env.DB, p.id, p.bonus_cents);
  return c.json({
    billing,
    by_status: by.results,
    total_denied_cents: by.results.reduce((s, r) => s + r.cents, 0),
    recovered_cents: by.results.filter((r) => r.status === "paid").reduce((s, r) => s + r.cents, 0),
    bonus_cents: p.bonus_cents, bonus_deadline: BONUS_DEADLINE,
    steps: [
      { key: "account", label: "Create your account", done: true, href: null },
      { key: "hipaa", label: "Sign the HIPAA release form", done: signed, href: "/hipaa" },
      { key: "connect", label: "Connect your EHR / practice management / billing system", done: conn!.n > 0, href: "/integrations" },
      { key: "upload", label: "Upload your first denials", done: files!.n > 0, href: "/upload" },
      { key: "ai", label: "Connect an AI assistant (MCP)", done: toks!.n > 0, href: "/integrations#mcp" },
    ],
  });
});

app.get("/api/claims", async (c: C) => {
  const s = c.req.query("status");
  const p = c.get("practice").id;
  const q = s && (CLAIM_STATUSES as readonly string[]).includes(s)
    ? c.env.DB.prepare("SELECT * FROM claims WHERE practice_id=? AND status=? ORDER BY created_at DESC LIMIT 500").bind(p, s)
    : c.env.DB.prepare("SELECT * FROM claims WHERE practice_id=? ORDER BY created_at DESC LIMIT 500").bind(p);
  return c.json({ claims: (await q.all()).results });
});
app.post("/api/claims", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  if (!(await hipaaSigned(c))) return c.json({ error: "hipaa_required" }, 409);
  const claimId = String(b.claim_id ?? "").trim(), carc = String(b.carc ?? "").trim(), amt = Math.round(Number(b.denied_amount) * 100);
  if (!claimId || !carc || !(amt > 0)) return c.json({ error: "claim_id, carc and a positive denied_amount are required." }, 400);
  const i = carcInfo(carc);
  await importDenials(c.env, c.get("practice").id, [{ claim_id: claimId, payer_icn: String(b.payer_icn ?? ""), billed_cents: 0, paid_cents: 0, denied_cents: amt, carc, group: "CO", category: i.category, recommended_action: i.action }], "manual", null, b.payer, b.notes);
  return c.json({ ok: true });
});
app.patch("/api/claims/:id", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  if (b.status && !(CLAIM_STATUSES as readonly string[]).includes(b.status)) return c.json({ error: "invalid status" }, 400);
  const r = await c.env.DB.prepare("UPDATE claims SET status=COALESCE(?,status), notes=COALESCE(?,notes), updated_at=datetime('now') WHERE id=? AND practice_id=?")
    .bind(b.status ?? null, b.notes ?? null, c.req.param("id"), c.get("practice").id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
});

app.delete("/api/campaigns/:id", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id");
  const r = await c.env.DB.prepare("DELETE FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
});
app.get("/api/claims/:id/appeal", async (c: C) => {
  const cl = await c.env.DB.prepare("SELECT * FROM claims WHERE id=? AND practice_id=?").bind(c.req.param("id"), c.get("practice").id).first<any>();
  return cl ? c.json({ letter: draftAppeal(cl, c.get("practice").name) }) : c.json({ error: "not found" }, 404);
});

// ---------- uploads ----------
app.post("/api/uploads", async (c: C) => {
  if (!(await hipaaSigned(c))) return c.json({ error: "hipaa_required" }, 409);
  const p = c.get("practice");
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) return c.json({ error: "Choose a file to upload." }, 400);
  if (file.size > MAX_UPLOAD) return c.json({ error: "File is larger than 25 MB." }, 413);
  const fileId = uid();
  const safeName = file.name.replace(/[^\w.\- ]/g, "_").slice(0, 120) || "upload";
  const key = `${p.id}/${fileId}/${safeName}`;
  const buf = await file.arrayBuffer();
  await c.env.FILES?.put(key, buf, { httpMetadata: { contentType: file.type || "application/octet-stream" } });
  let kind = "document", imported = 0, denials: Denial[] = [];
  const looksText = /\.(edi|835|txt|csv|x12)$/i.test(safeName) || file.type.startsWith("text/");
  if (looksText) {
    const t = new TextDecoder().decode(buf);
    try {
      if (looksLike835(t)) { kind = "835"; denials = parse835(t); }
      else if (/\.csv$/i.test(safeName)) { kind = "csv"; denials = parseCsv(t); }
    } catch (e: any) { await c.env.FILES?.delete(key); return c.json({ error: e.message }, 400); }
  }
  await c.env.DB.prepare("INSERT INTO files (id,practice_id,r2_key,filename,content_type,size,kind) VALUES (?,?,?,?,?,?,?)")
    .bind(fileId, p.id, key, safeName, file.type || null, file.size, kind).run();
  if (denials.length) {
    imported = await importDenials(c.env, p.id, denials, "upload", fileId);
    await c.env.DB.prepare("UPDATE files SET claims_imported=? WHERE id=?").bind(imported, fileId).run();
  }
  await audit(c, p.id, c.get("user").id, "file_uploaded", `${kind} ${fileId}`);
  return c.json({ ok: true, file_id: fileId, kind, claims_imported: imported, denied_cents: denials.reduce((s, d) => s + d.denied_cents, 0) });
});
app.get("/api/files", async (c: C) =>
  c.json({ files: (await c.env.DB.prepare("SELECT id,filename,kind,size,claims_imported,created_at FROM files WHERE practice_id=? ORDER BY created_at DESC LIMIT 200").bind(c.get("practice").id).all()).results }));
app.get("/api/files/:id/download", async (c: C) => {
  const f = await c.env.DB.prepare("SELECT r2_key, filename, content_type FROM files WHERE id=? AND practice_id=?").bind(c.req.param("id"), c.get("practice").id).first<any>();
  if (!f) return c.json({ error: "not found" }, 404);
  if (!c.env.FILES) return c.json({ error: "Original file storage is not enabled on this deployment; the claims it contained were imported." }, 404);
  const o = await c.env.FILES.get(f.r2_key);
  if (!o) return c.json({ error: "not found" }, 404);
  await audit(c, c.get("practice").id, c.get("user").id, "file_downloaded", c.req.param("id"));
  return new Response(o.body, { headers: { "content-type": f.content_type || "application/octet-stream", "content-disposition": `attachment; filename="${f.filename}"`, "x-content-type-options": "nosniff" } });
});

// ---------- MCP API tokens ----------
app.get("/api/tokens", async (c: C) =>
  c.json({ tokens: (await c.env.DB.prepare("SELECT id,name,token_prefix,created_at,last_used_at FROM api_tokens WHERE practice_id=?").bind(c.get("practice").id).all()).results }));
app.post("/api/tokens", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const token = "dop_" + randomHex(24);
  await c.env.DB.prepare("INSERT INTO api_tokens (id,practice_id,name,token_hash,token_prefix) VALUES (?,?,?,?,?)")
    .bind(uid(), c.get("practice").id, String(b.name || "AI assistant").slice(0, 60), await sha256Hex(token), token.slice(0, 8)).run();
  await audit(c, c.get("practice").id, c.get("user").id, "mcp_token_created");
  return c.json({ token, mcp_url: new URL("/mcp", c.req.url).toString() }); // shown once
});
app.delete("/api/tokens/:id", async (c: C) => {
  await c.env.DB.prepare("DELETE FROM api_tokens WHERE id=? AND practice_id=?").bind(c.req.param("id"), c.get("practice").id).run();
  return c.json({ ok: true });
});

app.all("/mcp", async (c: C) => {
  if (c.req.method === "GET") return c.json({ error: "Use POST with a JSON-RPC body." }, 405);
  if (c.req.method !== "POST") return c.json({ error: "method not allowed" }, 405);
  const auth = c.req.header("authorization") ?? "";
  const tok = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const row = tok ? await c.env.DB.prepare("SELECT t.id, p.id pid, p.name pname FROM api_tokens t JOIN practices p ON p.id=t.practice_id WHERE t.token_hash=?").bind(await sha256Hex(tok)).first<any>() : null;
  if (!row) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: send 'Authorization: Bearer <token>'" } }, 401);
  const signed = await c.env.DB.prepare("SELECT 1 x FROM hipaa_forms WHERE practice_id=? AND form_version=?").bind(row.pid, FORM_VERSION).first();
  if (!signed) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32002, message: "HIPAA release form not signed" } }, 403);
  c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE api_tokens SET last_used_at=datetime('now') WHERE id=?").bind(row.id).run());
  const body = await c.req.json<any>().catch(() => null);
  if (!body) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  const out = await handleMcp(c.env, row.pid, row.pname, body);
  return out === null || (Array.isArray(out) && !out.length) ? new Response(null, { status: 202 }) : c.json(out);
});

// ---------- EZ quick connect ----------
const SYSTEMS = ["Epic", "athenahealth", "eClinicalWorks", "NextGen", "Tebra (Kareo)", "AdvancedMD", "Practice Fusion", "ModMed", "Greenway", "CareCloud", "DrChrono", "Waystar", "Availity", "Change Healthcare", "Office Ally", "Other"];
const CATEGORIES = ["EHR", "EMR", "Practice management", "Third-party billing", "Clearinghouse"];
app.get("/api/connection-options", (c) => c.json({ systems: SYSTEMS, categories: CATEGORIES }));

app.get("/api/connections", async (c: C) =>
  c.json({ connections: (await c.env.DB.prepare("SELECT id,system_name,category,contact_email,status,link_expires_at,ingest_key_prefix,created_at FROM connections WHERE practice_id=? ORDER BY created_at DESC").bind(c.get("practice").id).all()).results }));

async function issueLink(c: C, connId: string) {
  const link = randomHex(24), ingest = "dopi_" + randomHex(24);
  await c.env.DB.prepare("UPDATE connections SET link_hash=?, link_expires_at=?, ingest_key_hash=?, ingest_key_prefix=?, updated_at=datetime('now') WHERE id=?")
    .bind(await sha256Hex(link), isoPlus(7 * 864e5), await sha256Hex(ingest), ingest.slice(0, 9), connId).run();
  const origin = new URL(c.req.url).origin;
  return { connect_url: `${origin}/connect/${link}`, ingest_url: `${origin}/api/ingest`, ingest_key: ingest, expires_in_days: 7 };
}
app.post("/api/connections", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const sys = String(b.system_name ?? "").trim().slice(0, 80), cat = String(b.category ?? "");
  if (!sys || !CATEGORIES.includes(cat)) return c.json({ error: "Choose a system and category." }, 400);
  const id = uid();
  await c.env.DB.prepare("INSERT INTO connections (id,practice_id,system_name,category,contact_email) VALUES (?,?,?,?,?)").bind(id, c.get("practice").id, sys, cat, b.contact_email ? String(b.contact_email).slice(0, 120) : null).run();
  await audit(c, c.get("practice").id, c.get("user").id, "connection_created", sys);
  return c.json({ id, ...(await issueLink(c, id)) });
});
app.post("/api/connections/:id/link", async (c: C) => {
  const own = await c.env.DB.prepare("SELECT 1 x FROM connections WHERE id=? AND practice_id=?").bind(c.req.param("id"), c.get("practice").id).first();
  if (!own) return c.json({ error: "not found" }, 404);
  return c.json(await issueLink(c, c.req.param("id") ?? ""));
});
app.delete("/api/connections/:id", async (c: C) => {
  await c.env.DB.prepare("DELETE FROM connections WHERE id=? AND practice_id=?").bind(c.req.param("id"), c.get("practice").id).run();
  return c.json({ ok: true });
});

// Public, token-gated page + API used by the practice's EHR admin / biller.
const connByLink = async (c: C, token: string) =>
  c.env.DB.prepare("SELECT c.id, c.system_name, c.category, c.status, p.name practice FROM connections c JOIN practices p ON p.id=c.practice_id WHERE c.link_hash=? AND c.link_expires_at > ?")
    .bind(await sha256Hex(token), new Date().toISOString()).first<any>();
app.get("/connect/:token", async (c: C) => c.env.ASSETS.fetch(new Request(new URL("/connect-link.html", c.req.url))));
app.get("/api/connect/:token", async (c: C) => {
  const r = await connByLink(c, c.req.param("token") ?? "");
  return r ? c.json({ practice: r.practice, system_name: r.system_name, category: r.category, status: r.status }) : c.json({ error: "This link is invalid or has expired." }, 404);
});
app.post("/api/connect/:token", async (c: C) => {
  const r = await connByLink(c, c.req.param("token") ?? "");
  if (!r) return c.json({ error: "This link is invalid or has expired." }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  const creds = { method: String(b.method ?? "").slice(0, 40), host: String(b.host ?? "").slice(0, 200), username: String(b.username ?? "").slice(0, 200), password: String(b.password ?? "").slice(0, 500), client_id: String(b.client_id ?? "").slice(0, 200), client_secret: String(b.client_secret ?? "").slice(0, 500), notes: String(b.notes ?? "").slice(0, 1000) };
  if (!creds.method) return c.json({ error: "Choose a connection method." }, 400);
  try {
    await c.env.DB.prepare("UPDATE connections SET enc_credentials=?, status='credentials_received', updated_at=datetime('now') WHERE id=?").bind(await encryptJson(c.env, creds), r.id).run();
  } catch { return c.json({ error: "Server is not configured to store credentials securely yet." }, 500); }
  await audit(c, null, null, "connection_credentials_received", r.id);
  return c.json({ ok: true });
});

// Push ingestion for connected systems (X-Ingest-Key). Accepts raw 835 text or JSON {claims:[...]}.
app.post("/api/ingest", async (c: C) => {
  const key = c.req.header("x-ingest-key") ?? "";
  const conn = key ? await c.env.DB.prepare("SELECT id, practice_id FROM connections WHERE ingest_key_hash=?").bind(await sha256Hex(key)).first<any>() : null;
  if (!conn) return c.json({ error: "invalid ingest key" }, 401);
  if (!(await c.env.DB.prepare("SELECT 1 x FROM hipaa_forms WHERE practice_id=? AND form_version=?").bind(conn.practice_id, FORM_VERSION).first())) return c.json({ error: "hipaa_required" }, 403);
  const raw = await c.req.text();
  let denials: Denial[] = [];
  try {
    if (looksLike835(raw)) denials = parse835(raw);
    else {
      const j = JSON.parse(raw);
      denials = (j.claims ?? []).map((x: any) => { const i = carcInfo(String(x.carc)); return { claim_id: String(x.claim_id), payer_icn: String(x.payer_icn ?? ""), billed_cents: Math.round(Number(x.billed ?? 0) * 100), paid_cents: Math.round(Number(x.paid ?? 0) * 100), denied_cents: Math.round(Number(x.denied) * 100), carc: String(x.carc), group: "CO", category: i.category, recommended_action: i.action }; });
    }
  } catch { return c.json({ error: "Body must be X12 835 text or JSON {claims:[{claim_id,carc,denied}]}" }, 400); }
  const n = await importDenials(c.env, conn.practice_id, denials, "ingest", null);
  await c.env.DB.prepare("UPDATE connections SET status='connected', updated_at=datetime('now') WHERE id=?").bind(conn.id).run();
  return c.json({ ok: true, claims_imported: n });
});

// ---------- pre-submission check (visit level vs note, missed add-ons, modifier 25) ----------
// Visit notes are PHI, so the HIPAA release must be signed first. Nothing is stored; suggestions only.
app.post("/api/precheck", async (c: C) => {
  if (!(await hipaaSigned(c))) return c.json({ error: "sign the HIPAA release first" }, 409);
  const body = await c.req.json().catch(() => null);
  const visits: Visit[] = Array.isArray(body) ? body : body?.visits;
  if (!Array.isArray(visits) || !visits.length) return c.json({ error: "send { visits: [...] }" }, 400);
  if (visits.length > 500) return c.json({ error: "max 500 visits per request" }, 400);
  const bad = visits.find((v) => !v || typeof v.visit_id !== "string" || typeof v.note !== "string" || !Array.isArray(v.billed) || !["new", "established"].includes(v.patient_type));
  if (bad) return c.json({ error: "each visit needs visit_id, patient_type (new|established), billed [codes] and note" }, 400);
  const out = precheckBatch(visits);
  await audit(c, c.get("practice").id, c.get("user").id, "precheck", `${out.visits} visits, ${out.visits_flagged} flagged`);
  return c.json(out);
});

// ---------- full claim scrubber (CMS-1500 / UB-04 + medical necessity + optional visit note) ----------
app.post("/api/claimcheck", async (c: C) => {
  if (!(await hipaaSigned(c))) return c.json({ error: "sign the HIPAA release first" }, 409);
  const body = await c.req.json().catch(() => null);
  const claims: Claim[] = Array.isArray(body) ? body : body?.claims;
  if (!Array.isArray(claims) || !claims.length) return c.json({ error: "send { claims: [...] }" }, 400);
  if (claims.length > 200) return c.json({ error: "max 200 claims per request" }, 400);
  const badClaim = claims.map((cl) => validateClaimInput(cl)).find(Boolean);
  if (badClaim) return c.json({ error: `Invalid claim: ${badClaim}` }, 400);
  const out = checkClaimBatch(claims);
  await audit(c, c.get("practice").id, c.get("user").id, "claimcheck", `${out.claims} claims, ${out.claims_flagged} flagged`);
  return c.json(out);
});

// ---------- payer policies, evidence-to-policy gap audit, and shadow-rule learning loop ----------
app.get("/api/policies", async (c: C) => {
  const policies = await lookupPolicies(c.env.DB, {
    payer: c.req.query("payer") || undefined,
    cpt_code: c.req.query("cpt_code") || undefined,
    carc: c.req.query("carc") || undefined,
  });
  return c.json({ count: policies.length, policies });
});

app.post("/api/policies", async (c: C) => {
  const b = await c.req.json<PayerPolicy>().catch(() => null);
  if (!b || !b.payer || !b.policy_id || !b.title || !Array.isArray(b.criteria))
    return c.json({ error: "send { payer, policy_id, title, cpt_codes, carc_codes, criteria }" }, 400);
  const id = await upsertPolicy(c.env.DB, {
    ...b,
    cpt_codes: Array.isArray(b.cpt_codes) ? b.cpt_codes : [],
    carc_codes: Array.isArray(b.carc_codes) ? b.carc_codes : [],
  });
  await audit(c, c.get("practice").id, c.get("user").id, "policy_upsert", `${b.payer}:${b.policy_id}`);
  return c.json({ id, ok: true });
});

app.post("/api/appeals/audit", async (c: C) => {
  if (!(await hipaaSigned(c))) return c.json({ error: "sign the HIPAA release first" }, 409);
  const b = await c.req.json<any>().catch(() => null);
  if (!b || !b.claim_id || !b.payer || !b.cpt_code || !b.carc || typeof b.note !== "string")
    return c.json({ error: "send { claim_id, payer, cpt_code, carc, note, denied_amount?, payer_icn? }" }, 400);
  const policies = await lookupPolicies(c.env.DB, {
    payer: String(b.payer),
    cpt_code: String(b.cpt_code),
    carc: String(b.carc),
  });
  const result = analyzeEvidenceGap(
    {
      claim_id: String(b.claim_id),
      payer: String(b.payer),
      cpt_code: String(b.cpt_code),
      carc: String(b.carc),
      note: b.note,
      denied_cents: b.denied_amount ? Math.round(Number(b.denied_amount) * 100) : 0,
      payer_icn: b.payer_icn ? String(b.payer_icn) : null,
      practice_name: c.get("practice").name,
    },
    policies
  );
  await audit(c, c.get("practice").id, c.get("user").id, "appeal_audit", `${b.claim_id} readiness=${result.readiness_score}`);
  return c.json(result);
});

app.post("/api/appeals/outcome", async (c: C) => {
  const b = await c.req.json<any>().catch(() => null);
  if (!b || !b.claim_id || !b.payer || !b.cpt_code || !b.carc || !["overturned", "upheld", "partial"].includes(b.outcome))
    return c.json({ error: "send { claim_id, payer, cpt_code, carc, outcome: overturned|upheld|partial }" }, 400);
  const saved = await recordAppealOutcome(c.env.DB, c.get("practice").id, {
    claim_id: String(b.claim_id),
    payer: String(b.payer),
    cpt_code: String(b.cpt_code),
    carc: String(b.carc),
    outcome: b.outcome,
    icd10_codes: Array.isArray(b.icd10_codes) ? b.icd10_codes : [],
    modifiers: Array.isArray(b.modifiers) ? b.modifiers : [],
    policy_id: b.policy_id ? String(b.policy_id) : null,
    winning_evidence: b.winning_evidence ? String(b.winning_evidence) : null,
    recovered_cents: b.recovered_amount ? Math.round(Number(b.recovered_amount) * 100) : 0,
  });
  await audit(c, c.get("practice").id, c.get("user").id, "appeal_outcome", `${b.claim_id} ${b.outcome}`);
  return c.json(saved);
});

app.get("/api/shadow-rules", async (c: C) => {
  const rules = await listShadowRules(c.env.DB, c.req.query("payer") || undefined);
  return c.json({ count: rules.length, rules });
});

// ---------- public stateless synthetic demo endpoint (no storage, no PHI) ----------
app.post("/api/demo/precheck", async (c: C) => {
  const limited = await checkRateLimit(c, "demo", 60, 60);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => null);
  if (!b || typeof b.note !== "string" || !Array.isArray(b.billed) || !["new", "established"].includes(b.patient_type))
    return c.json({ error: "send { patient_type, billed, note, minutes?, diagnoses? }" }, 400);
  if (b.note.length > 4000) return c.json({ error: "Demo note must be 4,000 characters or fewer." }, 400);
  const visit: Visit = {
    visit_id: "SYNTHETIC-DEMO",
    patient_type: b.patient_type,
    billed: b.billed.slice(0, 20).map(String),
    note: b.note,
    minutes: typeof b.minutes === "number" ? b.minutes : undefined,
    diagnoses: Array.isArray(b.diagnoses) ? b.diagnoses.slice(0, 12).map(String) : undefined,
  };
  return c.json({ synthetic_demo: true, stored: false, result: precheckVisit(visit) });
});

app.post("/api/demo/scrub", async (c: C) => {
  const limited = await checkRateLimit(c, "demo", 60, 60);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => null);
  const claim = (b?.claim ?? b) as Claim;
  const bad = validateClaimInput(claim);
  if (bad || claim.lines.length > 25)
    return c.json({ error: bad ? `Invalid synthetic claim: ${bad}` : "Demo claim supports max 25 lines" }, 400);
  return c.json({ synthetic_demo: true, stored: false, result: checkClaim({ ...claim, test_claim: true }) });
});

app.post("/api/demo/parse835", async (c: C) => {
  const limited = await checkRateLimit(c, "demo", 60, 60);
  if (limited) return limited;
  const b = await c.req.json<any>().catch(() => null);
  const edi = String(b?.edi_text ?? "");
  if (!edi.trim()) return c.json({ error: "Paste raw X12 835 text to decode." }, 400);
  if (edi.length > 24000) return c.json({ error: "Demo 835 input must be 24,000 characters or fewer." }, 400);
  try {
    const denials = parse835(edi);
    const total = denials.reduce((s, d) => s + d.denied_cents, 0);
    const sampleAppeals = denials.slice(0, 10).map((d) =>
      draftAppeal({ claim_id: d.claim_id, payer_icn: d.payer_icn, carc: d.carc, category: d.category, denied_cents: d.denied_cents }, "Your Medical Practice")
    );
    return c.json({ synthetic_demo: true, stored: false, denials, total_denied_cents: total, sample_appeals: sampleAppeals });
  } catch (e: any) {
    return c.json({ error: e?.message || "Invalid X12 835 format." }, 400);
  }
});

// ---------- automated Stripe billing (Customer, Setup, Subscriptions, Invoices, Portal & Webhooks) ----------
async function stripePost(env: Env, path: string, params: Record<string, string>) {
  const sr = await fetch(`https://api.stripe.com/v1${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const sj = await sr.json<any>().catch(() => ({}));
  return { ok: sr.ok, status: sr.status, data: sj };
}

async function ensureStripeCustomer(env: Env, practice: { id: string; name: string }, user: { email: string; name: string }) {
  const row = await env.DB.prepare("SELECT stripe_customer_id FROM practices WHERE id=?").bind(practice.id).first<any>();
  if (row?.stripe_customer_id) return String(row.stripe_customer_id);
  const res = await stripePost(env, "/customers", {
    email: user.email,
    name: `${practice.name} (${user.name})`,
    "metadata[practice_id]": practice.id,
  });
  if (!res.ok || !res.data?.id) throw new Error(res.data?.error?.message || "Could not create Stripe customer");
  await env.DB.prepare("UPDATE practices SET stripe_customer_id=? WHERE id=?").bind(res.data.id, practice.id).run();
  return String(res.data.id);
}

app.get("/api/billing/status", async (c: C) => {
  const p = c.get("practice");
  const [prow, billing, events] = await Promise.all([
    c.env.DB.prepare("SELECT stripe_customer_id, stripe_subscription_id, billing_plan, payment_method_status FROM practices WHERE id=?").bind(p.id).first<any>(),
    computePracticeBilling(c.env.DB, p.id, p.bonus_cents),
    c.env.DB.prepare("SELECT id, stripe_session_id, kind, amount_cents, currency, status, created_at FROM billing_events WHERE practice_id=? ORDER BY created_at DESC LIMIT 30").bind(p.id).all(),
  ]);
  return c.json({
    stripe_configured: !!c.env.STRIPE_SECRET_KEY,
    stripe_customer_id: prow?.stripe_customer_id ?? null,
    stripe_subscription_id: prow?.stripe_subscription_id ?? null,
    billing_plan: prow?.billing_plan ?? "success_fee",
    payment_method_status: prow?.payment_method_status ?? "none",
    bonus_cents: p.bonus_cents,
    bonus_deadline: BONUS_DEADLINE,
    billing,
    plans: {
      priority_onboarding: { amount_cents: 49900, price_id: c.env.STRIPE_PRICE_ONBOARDING ?? null },
      enterprise_monthly: { amount_cents: 29900, interval: "month", price_id: c.env.STRIPE_PRICE_ENTERPRISE ?? null },
    },
    events: events.results,
  });
});

app.post("/api/billing/setup-payment", async (c: C) => {
  const p = c.get("practice"), u = c.get("user");
  if (!c.env.STRIPE_SECRET_KEY) return c.json({ configured: false, error: "Stripe is not configured on this server." }, 503);
  let customerId: string;
  try { customerId = await ensureStripeCustomer(c.env, p, u); } catch (e: any) { return c.json({ error: e.message }, 502); }
  const origin = new URL(c.req.url).origin;
  const res = await stripePost(c.env, "/checkout/sessions", {
    mode: "setup",
    customer: customerId,
    "payment_method_types[0]": "card",
    "payment_method_types[1]": "us_bank_account",
    success_url: `${origin}/billing?setup=1`,
    cancel_url: `${origin}/billing?setup=0`,
    "metadata[practice_id]": p.id,
    "metadata[kind]": "payment_method_setup",
  });
  if (!res.ok || !res.data?.url) return c.json({ error: res.data?.error?.message || "Stripe setup session failed" }, 502);
  await audit(c, p.id, u.id, "payment_setup_started", res.data.id);
  return c.json({ ok: true, checkout_url: res.data.url, session_id: res.data.id });
});

app.post("/api/billing/checkout", async (c: C) => {
  const p = c.get("practice"), u = c.get("user");
  const b = await c.req.json<any>().catch(() => ({}));
  const kind = b.kind === "enterprise_monthly" ? "enterprise_monthly"
    : b.kind === "priority_onboarding" ? "priority_onboarding"
    : "invoice_settlement";
  if (kind === "enterprise_monthly") {
    const prow = await c.env.DB.prepare("SELECT billing_plan FROM practices WHERE id=?").bind(p.id).first<any>();
    if (prow?.billing_plan === "enterprise_monthly") {
      return c.json({ error: "Your Enterprise Protocol Plan is already active — manage it in the Stripe Billing Portal." }, 409);
    }
  }
  const bill = await computePracticeBilling(c.env.DB, p.id, p.bonus_cents);
  const amountCents = kind === "enterprise_monthly" ? 29900 : kind === "priority_onboarding" ? 49900 : bill.amount_due_cents;
  if (amountCents < 100) return c.json({ error: "No balance due right now — your protocol credit covers current fees." }, 400);
  if (!c.env.STRIPE_SECRET_KEY) {
    return c.json({
      configured: false,
      error: "Stripe Checkout is ready — set STRIPE_SECRET_KEY via `wrangler secret put STRIPE_SECRET_KEY` to activate live card/ACH collection.",
      amount_cents: amountCents,
    }, 503);
  }
  let customerId: string;
  try { customerId = await ensureStripeCustomer(c.env, p, u); } catch (e: any) { return c.json({ error: e.message }, 502); }
  const origin = new URL(c.req.url).origin;
  const params: Record<string, string> = {
    mode: kind === "enterprise_monthly" ? "subscription" : "payment",
    customer: customerId,
    success_url: `${origin}/billing?paid=1&kind=${kind}`,
    cancel_url: `${origin}/billing?paid=0`,
    "line_items[0][quantity]": "1",
    "metadata[practice_id]": p.id,
    "metadata[kind]": kind,
  };
  if (kind === "enterprise_monthly" && c.env.STRIPE_PRICE_ENTERPRISE) {
    params["line_items[0][price]"] = c.env.STRIPE_PRICE_ENTERPRISE;
  } else if (kind === "priority_onboarding" && c.env.STRIPE_PRICE_ONBOARDING) {
    params["line_items[0][price]"] = c.env.STRIPE_PRICE_ONBOARDING;
  } else {
    params["line_items[0][price_data][currency]"] = "usd";
    params["line_items[0][price_data][unit_amount]"] = String(amountCents);
    params["line_items[0][price_data][product_data][name]"] =
      kind === "enterprise_monthly" ? "PROclaim — Enterprise Protocol Plan"
      : kind === "priority_onboarding" ? "PROclaim — Priority EHR & MCP Onboarding"
      : "PROclaim — Protocol Recovery Fees";
    if (kind === "enterprise_monthly") params["line_items[0][price_data][recurring][interval]"] = "month";
  }
  const res = await stripePost(c.env, "/checkout/sessions", params);
  if (!res.ok || !res.data?.url) return c.json({ error: res.data?.error?.message || "Stripe checkout failed" }, 502);
  await c.env.DB.prepare(
    "INSERT OR IGNORE INTO billing_events (id,practice_id,stripe_session_id,stripe_customer_id,kind,amount_cents,status) VALUES (?,?,?,?,?,?,?)"
  ).bind(uid(), p.id, res.data.id, customerId, kind, amountCents, "checkout_created").run();
  await audit(c, p.id, u.id, "checkout_created", `${kind} ${amountCents}`);
  return c.json({ ok: true, checkout_url: res.data.url, session_id: res.data.id, amount_cents: amountCents });
});

app.post("/api/billing/portal", async (c: C) => {
  const p = c.get("practice"), u = c.get("user");
  if (!c.env.STRIPE_SECRET_KEY) return c.json({ error: "Stripe is not configured." }, 503);
  let customerId: string;
  try { customerId = await ensureStripeCustomer(c.env, p, u); } catch (e: any) { return c.json({ error: e.message }, 502); }
  const origin = new URL(c.req.url).origin;
  const res = await stripePost(c.env, "/billing_portal/sessions", {
    customer: customerId,
    return_url: `${origin}/billing`,
  });
  if (!res.ok || !res.data?.url) return c.json({ error: res.data?.error?.message || "Could not open Stripe Billing Portal" }, 502);
  return c.json({ ok: true, portal_url: res.data.url });
});

app.post("/api/billing/webhook", async (c: C) => {
  if (!c.env.STRIPE_WEBHOOK_SECRET) return c.json({ error: "webhook secret not configured" }, 503);
  const sig = c.req.header("stripe-signature") ?? "";
  const raw = await c.req.text();
  if (!(await verifyStripeSignature(raw, sig, c.env.STRIPE_WEBHOOK_SECRET))) return c.json({ error: "invalid signature" }, 400);
  const ev = JSON.parse(raw);
  const obj = ev.data?.object ?? {};

  if (ev.type === "checkout.session.completed") {
    const practiceId = obj.metadata?.practice_id ?? null;
    const kind = obj.metadata?.kind ?? "payment";
    if (obj.mode === "setup") {
      if (practiceId) {
        await c.env.DB.prepare("UPDATE practices SET payment_method_status='on_file', stripe_customer_id=COALESCE(stripe_customer_id,?) WHERE id=?")
          .bind(obj.customer ?? null, practiceId).run();
      }
      await audit(c, practiceId, null, "payment_method_saved", String(obj.id ?? ""));
    } else {
      await c.env.DB.prepare(
        `INSERT INTO billing_events (id,practice_id,stripe_session_id,stripe_customer_id,kind,amount_cents,currency,status)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(stripe_session_id) DO UPDATE SET status='paid', stripe_customer_id=excluded.stripe_customer_id, amount_cents=excluded.amount_cents`
      ).bind(uid(), practiceId, obj.id ?? uid(), obj.customer ?? null, kind, obj.amount_total ?? 0, obj.currency ?? "usd", "paid").run();
      if (practiceId) {
        const nextPlan = kind === "enterprise_monthly" ? "enterprise_monthly" : undefined;
        await c.env.DB.prepare(
          `UPDATE practices SET payment_method_status='on_file', stripe_customer_id=COALESCE(stripe_customer_id,?),
            stripe_subscription_id=COALESCE(?,stripe_subscription_id), billing_plan=COALESCE(?,billing_plan) WHERE id=?`
        ).bind(obj.customer ?? null, obj.subscription ?? null, nextPlan ?? null, practiceId).run();
      }
      await audit(c, practiceId, null, "payment_received", `${obj.id} ${obj.amount_total ?? 0}`);
    }
  } else if (ev.type === "setup_intent.succeeded" && obj.customer) {
    await c.env.DB.prepare("UPDATE practices SET payment_method_status='on_file' WHERE stripe_customer_id=?").bind(obj.customer).run();
  } else if (ev.type === "invoice.paid" && obj.customer) {
    const prow = await c.env.DB.prepare("SELECT id FROM practices WHERE stripe_customer_id=?").bind(obj.customer).first<any>();
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO billing_events (id,practice_id,stripe_session_id,stripe_customer_id,kind,amount_cents,currency,status)
       VALUES (?,?,?,?,?,?,?,?)`
    ).bind(uid(), prow?.id ?? null, obj.id ?? uid(), obj.customer, "invoice_paid", obj.amount_paid ?? 0, obj.currency ?? "usd", "paid").run();
  } else if (ev.type === "invoice.payment_failed" && obj.customer) {
    const prow = await c.env.DB.prepare("SELECT id FROM practices WHERE stripe_customer_id=?").bind(obj.customer).first<any>();
    await c.env.DB.prepare("UPDATE practices SET payment_method_status='action_required' WHERE stripe_customer_id=?").bind(obj.customer).run();
    await audit(c, prow?.id ?? null, null, "invoice_payment_failed", String(obj.id ?? ""));
  } else if (ev.type === "customer.subscription.updated" && obj.customer) {
    const subStatus = String(obj.status ?? "");
    const active = subStatus === "active" || subStatus === "trialing";
    const pmStatus = subStatus === "past_due" || subStatus === "unpaid" ? "action_required" : active ? "on_file" : undefined;
    await c.env.DB.prepare(
      `UPDATE practices SET
        billing_plan=?, stripe_subscription_id=?,
        payment_method_status=COALESCE(?, payment_method_status)
       WHERE stripe_customer_id=?`
    ).bind(active ? "enterprise_monthly" : "success_fee", active ? (obj.id ?? null) : null, pmStatus ?? null, obj.customer).run();
  } else if (ev.type === "customer.subscription.deleted" && obj.customer) {
    await c.env.DB.prepare("UPDATE practices SET billing_plan='success_fee', stripe_subscription_id=NULL WHERE stripe_customer_id=?").bind(obj.customer).run();
  }
  return c.json({ received: true });
});

// ---------- nationwide 7-touch outbound email campaigns (Resend + Cron + CAN-SPAM + NPPES) ----------
const TRANSPARENT_GIF = new Uint8Array([
  71,73,70,56,57,97,1,0,1,0,128,0,0,0,0,0,255,255,255,33,249,4,1,0,0,0,0,44,0,0,0,0,1,0,1,0,0,2,2,68,1,0,59,
]);

async function sendViaResend(env: Env, opts: { from: string; to: string; replyTo: string; subject: string; text: string; html: string; unsubUrl: string }) {
  if (!env.RESEND_API_KEY) return { ok: false, error: "RESEND_API_KEY not configured", id: null as string | null };
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: opts.from,
      to: [opts.to],
      reply_to: opts.replyTo,
      subject: opts.subject,
      text: opts.text,
      html: opts.html,
      headers: {
        "List-Unsubscribe": `<${opts.unsubUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    }),
  });
  const j = await r.json<any>().catch(() => ({}));
  if (!r.ok) return { ok: false, error: j?.message || `Resend HTTP ${r.status}`, id: null as string | null };
  return { ok: true, error: null as string | null, id: String(j.id ?? "") };
}

async function processDueCampaignSends(env: Env, origin: string, opts: { campaignId?: string; dryRun?: boolean; maxSends?: number } = {}) {
  const camps = opts.campaignId
    ? (await env.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(opts.campaignId).all<any>()).results
    : (await env.DB.prepare("SELECT * FROM campaigns WHERE status='active'").all<any>()).results;
  const summary: { sent: number; failed: number; skipped_unsub: number; dry_run: number; previews: any[] } = {
    sent: 0, failed: 0, skipped_unsub: 0, dry_run: 0, previews: [],
  };
  let budget = opts.maxSends ?? 100;

  for (const camp of camps) {
    if (budget <= 0) break;
    const sentToday = await env.DB.prepare(
      "SELECT COUNT(*) n FROM email_sends WHERE campaign_id=? AND status='sent' AND date(sent_at)=date('now')"
    ).bind(camp.id).first<any>();
    const remaining = Math.min(budget, Math.max(0, Number(camp.daily_cap || 50) - Number(sentToday?.n || 0)));
    if (remaining <= 0 && !opts.dryRun) continue;

    const due = (await env.DB.prepare(
      `SELECT * FROM campaign_prospects
       WHERE campaign_id=? AND status IN ('queued','active') AND current_step < 7 AND datetime(next_send_at) <= datetime('now')
       ORDER BY next_send_at ASC LIMIT ?`
    ).bind(camp.id, opts.dryRun ? Math.min(10, budget) : remaining).all<any>()).results;

    for (const p of due) {
      const unsub = await env.DB.prepare("SELECT 1 x FROM unsubscribes WHERE email=?").bind(p.email).first();
      if (unsub) {
        if (!opts.dryRun) await env.DB.prepare("UPDATE campaign_prospects SET status='unsubscribed' WHERE id=?").bind(p.id).run();
        summary.skipped_unsub++;
        continue;
      }
      const touch = SEVEN_TOUCH_SEQUENCE[Number(p.current_step) || 0];
      if (!touch) continue;
      const sendId = uid();
      const rendered = renderTouchEmail(touch, {
        origin,
        campaignId: camp.id,
        sendId,
        senderName: camp.sender_name,
        physicalAddress: camp.physical_address,
        unsubToken: p.unsub_token,
        prospect: p,
      });
      if (opts.dryRun) {
        summary.dry_run++;
        summary.previews.push({ to: p.email, step: touch.step, angle: touch.angle, subject: rendered.subject, text_preview: rendered.text.slice(0, 320) });
        continue;
      }
      const fromAddr = env.OUTBOUND_FROM || `${camp.sender_name} <onboarding@resend.dev>`;
      const res = await sendViaResend(env, {
        from: fromAddr, to: p.email, replyTo: camp.reply_to,
        subject: rendered.subject, text: rendered.text, html: rendered.html, unsubUrl: rendered.unsubUrl,
      });
      await env.DB.prepare(
        "INSERT INTO email_sends (id,campaign_id,prospect_id,step_number,subject,provider_id,status,error) VALUES (?,?,?,?,?,?,?,?)"
      ).bind(sendId, camp.id, p.id, touch.step, rendered.subject, res.id, res.ok ? "sent" : "failed", res.error).run();

      if (res.ok) {
        summary.sent++;
        budget--;
        const nextStep = touch.step;
        const done = nextStep >= SEVEN_TOUCH_SEQUENCE.length;
        const nextSql = done ? "datetime('now')" : `datetime('now', '+${touch.waitDaysAfter} days')`;
        await env.DB.prepare(
          `UPDATE campaign_prospects SET current_step=?, status=?, last_sent_at=datetime('now'), next_send_at=${nextSql} WHERE id=?`
        ).bind(nextStep, done ? "completed" : "active", p.id).run();
      } else {
        summary.failed++;
        summary.previews.push({ to: p.email, step: touch.step, error: res.error });
      }
    }
  }
  return summary;
}

app.get("/api/campaigns/sequence", (c: C) =>
  c.json({
    touches: SEVEN_TOUCH_SEQUENCE,
    states: US_STATES,
    resend_configured: !!c.env.RESEND_API_KEY,
    outbound_from: c.env.OUTBOUND_FROM || "onboarding@resend.dev (set OUTBOUND_FROM after verifying your domain in Resend)",
    cron_schedule: "Mon–Fri 14:00 UTC (9:00 AM ET) automatic nationwide drip",
  }));

app.get("/api/campaigns/nppes", async (c: C) => {
  const state = String(c.req.query("state") || "TX").toUpperCase().slice(0, 2);
  const taxonomy = String(c.req.query("taxonomy") || "Urgent Care").trim().slice(0, 80);
  const limit = Math.max(1, Math.min(50, Math.floor(Number(c.req.query("limit")) || 20)));
  const url = `https://npiregistry.cms.hhs.gov/api/?version=2.1&enumeration_type=NPI-2&address_purpose=LOCATION&state=${encodeURIComponent(state)}&taxonomy_description=${encodeURIComponent(taxonomy)}&limit=${limit}`;
  const r = await fetch(url, { headers: { accept: "application/json" } }).catch(() => null);
  if (!r || !r.ok) return c.json({ error: "CMS NPPES Registry lookup failed" }, 502);
  const j = await r.json<any>().catch(() => ({}));
  const practices = (j.results ?? []).map((x: any) => {
    const addr = (x.addresses ?? []).find((a: any) => a.address_purpose === "LOCATION") ?? x.addresses?.[0] ?? {};
    const tax = (x.taxonomies ?? []).find((t: any) => t.primary) ?? x.taxonomies?.[0] ?? {};
    const auth = x.basic?.authorized_official_first_name
      ? `${x.basic.authorized_official_first_name} ${x.basic.authorized_official_last_name || ""}`.trim()
      : "";
    return {
      npi: x.number,
      practice_name: x.basic?.organization_name || "",
      contact_name: auth,
      city: addr.city || "",
      state: addr.state || state,
      zip: String(addr.postal_code || "").slice(0, 5),
      phone: addr.telephone_number || "",
      specialty: tax.desc || taxonomy,
    };
  });
  return c.json({ state, taxonomy, count: practices.length, practices });
});

app.get("/api/campaigns", async (c: C) => {
  const p = c.get("practice");
  const rows = (await c.env.DB.prepare(
    `SELECT c.*,
      (SELECT COUNT(*) FROM campaign_prospects cp WHERE cp.campaign_id=c.id) total_prospects,
      (SELECT COUNT(*) FROM campaign_prospects cp WHERE cp.campaign_id=c.id AND cp.status IN ('queued','active')) active_prospects,
      (SELECT COUNT(*) FROM campaign_prospects cp WHERE cp.campaign_id=c.id AND cp.status='replied') replied,
      (SELECT COUNT(*) FROM campaign_prospects cp WHERE cp.campaign_id=c.id AND cp.status='converted') converted,
      (SELECT COUNT(*) FROM campaign_prospects cp WHERE cp.campaign_id=c.id AND cp.status='unsubscribed') unsubscribed,
      (SELECT COUNT(*) FROM email_sends es WHERE es.campaign_id=c.id AND es.status='sent') emails_sent,
      (SELECT COUNT(*) FROM email_sends es WHERE es.campaign_id=c.id AND es.opened_at IS NOT NULL) opens,
      (SELECT COUNT(*) FROM email_sends es WHERE es.campaign_id=c.id AND es.clicked_at IS NOT NULL) clicks
     FROM campaigns c WHERE c.practice_id=? ORDER BY c.created_at DESC`
  ).bind(p.id).all<any>()).results;
  return c.json({ campaigns: rows });
});

app.post("/api/campaigns", async (c: C) => {
  const u = c.get("user"), p = c.get("practice");
  const b = await c.req.json<any>().catch(() => ({}));
  const name = String(b.name ?? "Nationwide 50-State 7-Touch Campaign").trim().slice(0, 120);
  const segment = String(b.segment ?? "Urgent Care").trim().slice(0, 80);
  const states = String(b.states ?? "ALL").trim().toUpperCase().slice(0, 200) || "ALL";
  const dailyCap = Math.max(1, Math.min(500, Math.floor(Number(b.daily_cap) || 50)));
  const senderName = String(b.sender_name ?? `${u.name} · PROclaim`).trim().slice(0, 100);
  const replyTo = String(b.reply_to ?? u.email).trim().toLowerCase().slice(0, 160);
  const physicalAddress = String(b.physical_address ?? "PROclaim · United States").trim().slice(0, 200);
  const id = uid();
  await c.env.DB.prepare(
    "INSERT INTO campaigns (id,practice_id,name,segment,states,status,daily_cap,sender_name,reply_to,physical_address) VALUES (?,?,?,?,?,'draft',?,?,?,?)"
  ).bind(id, p.id, name, segment, states, dailyCap, senderName, replyTo, physicalAddress).run();
  await audit(c, p.id, u.id, "campaign_created", name);
  return c.json({ ok: true, id });
});

app.get("/api/campaigns/:id", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id");
  const camp = await c.env.DB.prepare("SELECT * FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).first<any>();
  if (!camp) return c.json({ error: "not found" }, 404);
  const [prospects, sends] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM campaign_prospects WHERE campaign_id=? ORDER BY created_at DESC LIMIT 300").bind(cid).all(),
    c.env.DB.prepare("SELECT * FROM email_sends WHERE campaign_id=? ORDER BY sent_at DESC LIMIT 100").bind(cid).all(),
  ]);
  return c.json({ campaign: camp, prospects: prospects.results, sends: sends.results });
});

app.patch("/api/campaigns/:id", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id");
  const b = await c.req.json<any>().catch(() => ({}));
  const validStatus = b.status && ["draft", "active", "paused", "completed"].includes(b.status) ? b.status : null;
  const dailyCap = b.daily_cap !== undefined ? Math.max(1, Math.min(500, Math.floor(Number(b.daily_cap)))) : null;
  const r = await c.env.DB.prepare(
    `UPDATE campaigns SET
      status=COALESCE(?,status), daily_cap=COALESCE(?,daily_cap),
      states=COALESCE(?,states), sender_name=COALESCE(?,sender_name),
      reply_to=COALESCE(?,reply_to), physical_address=COALESCE(?,physical_address),
      updated_at=datetime('now')
     WHERE id=? AND practice_id=?`
  ).bind(
    validStatus, dailyCap,
    b.states ? String(b.states).toUpperCase().slice(0, 200) : null,
    b.sender_name ? String(b.sender_name).slice(0, 100) : null,
    b.reply_to ? String(b.reply_to).trim().toLowerCase().slice(0, 160) : null,
    b.physical_address ? String(b.physical_address).slice(0, 200) : null,
    cid, p.id
  ).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
});

app.delete("/api/campaigns/:id", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id");
  const r = await c.env.DB.prepare("DELETE FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
});

app.post("/api/campaigns/:id/prospects", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id");
  const camp = await c.env.DB.prepare("SELECT id, segment FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).first<any>();
  if (!camp) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  let list: any[] = Array.isArray(b.prospects) ? b.prospects : [];
  if (typeof b.csv === "string" && b.csv.trim()) {
    const lines = b.csv.trim().split(/\r?\n/).filter(Boolean);
    const hasHdr = /email/i.test(lines[0]);
    const hdr = hasHdr ? lines[0].split(",").map((x: string) => x.trim().toLowerCase()) : ["email", "first_name", "practice_name", "state", "specialty", "doctor_count"];
    for (const line of hasHdr ? lines.slice(1) : lines) {
      const cols = line.split(",").map((x: string) => x.trim().replace(/^"|"$/g, ""));
      const obj: any = {};
      hdr.forEach((k: string, idx: number) => { obj[k] = cols[idx] ?? ""; });
      list.push(obj);
    }
  }
  if (!list.length) return c.json({ error: "Provide prospects array or csv text." }, 400);
  if (list.length > 500) return c.json({ error: "Max 500 prospects per import." }, 400);

  let imported = 0, skipped = 0;
  for (const item of list) {
    const email = String(item.email ?? "").trim().toLowerCase().slice(0, 160);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { skipped++; continue; }
    const suppressed = await c.env.DB.prepare("SELECT 1 x FROM unsubscribes WHERE email=?").bind(email).first();
    if (suppressed) { skipped++; continue; }
    const r = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO campaign_prospects (id,campaign_id,email,first_name,practice_name,state,city,npi,specialty,doctor_count,unsub_token)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      uid(), cid, email,
      String(item.first_name ?? item.name ?? "").trim().slice(0, 80) || null,
      String(item.practice_name ?? "").trim().slice(0, 140) || null,
      String(item.state ?? "").trim().toUpperCase().slice(0, 2) || null,
      String(item.city ?? "").trim().slice(0, 80) || null,
      String(item.npi ?? "").trim().slice(0, 10) || null,
      String(item.specialty ?? camp.segment ?? "").trim().slice(0, 80) || null,
      Math.max(1, Math.min(500, Math.floor(Number(item.doctor_count) || 3))),
      randomHex(16)
    ).run();
    if (r.meta.changes) imported++; else skipped++;
  }
  return c.json({ ok: true, imported, skipped });
});

app.post("/api/campaigns/:id/prospects/:pid/status", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id"), pid = c.req.param("pid");
  const camp = await c.env.DB.prepare("SELECT 1 x FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).first();
  if (!camp) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  if (!["queued", "active", "replied", "converted", "unsubscribed", "bounced"].includes(b.status)) {
    return c.json({ error: "invalid status" }, 400);
  }
  const row = await c.env.DB.prepare("SELECT email FROM campaign_prospects WHERE id=? AND campaign_id=?").bind(pid, cid).first<any>();
  if (!row) return c.json({ error: "prospect not found" }, 404);
  await c.env.DB.prepare("UPDATE campaign_prospects SET status=? WHERE id=?").bind(b.status, pid).run();
  if (b.status === "unsubscribed") {
    await c.env.DB.prepare("INSERT OR IGNORE INTO unsubscribes (email,reason) VALUES (?,?)").bind(row.email, "manual_opt_out").run();
  }
  return c.json({ ok: true });
});

app.post("/api/campaigns/:id/send-now", async (c: C) => {
  const p = c.get("practice"), cid = c.req.param("id");
  const camp = await c.env.DB.prepare("SELECT id FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).first();
  if (!camp) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  if (!b.dry_run && (!c.env.OUTBOUND_FROM || c.env.OUTBOUND_FROM.includes("onboarding@resend.dev"))) {
    return c.json({
      error: "Verified sending domain required before external sends: verify your domain in Resend and run `npx wrangler secret put OUTBOUND_FROM` (use Dry-Run Preview or Send Test Email meanwhile).",
    }, 412);
  }
  const res = await processDueCampaignSends(c.env, new URL(c.req.url).origin, {
    campaignId: cid, dryRun: !!b.dry_run, maxSends: Math.min(50, Math.max(1, Number(b.limit) || 25)),
  });
  return c.json({ ok: true, ...res });
});

// Resend bounce & complaint auto-suppression webhook (protects sender reputation automatically)
app.post("/api/campaigns/webhook", async (c: C) => {
  const ev = await c.req.json<any>().catch(() => null);
  const type = String(ev?.type ?? "");
  const recipients: string[] = Array.isArray(ev?.data?.to) ? ev.data.to : ev?.data?.to ? [String(ev.data.to)] : [];
  if ((type === "email.bounced" || type === "email.complained") && recipients.length) {
    for (const rawEmail of recipients) {
      const em = String(rawEmail).trim().toLowerCase();
      if (!em) continue;
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT OR IGNORE INTO unsubscribes (email,reason) VALUES (?,?)").bind(em, type),
        c.env.DB.prepare("UPDATE campaign_prospects SET status=? WHERE email=?").bind(type === "email.bounced" ? "bounced" : "unsubscribed", em),
      ]);
    }
  }
  return c.json({ received: true });
});

app.post("/api/campaigns/:id/test-email", async (c: C) => {
  const p = c.get("practice"), u = c.get("user"), cid = c.req.param("id");
  const camp = await c.env.DB.prepare("SELECT * FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).first<any>();
  if (!camp) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  const to = String(b.to ?? u.email).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return c.json({ error: "Enter a valid test email." }, 400);
  const stepIdx = Math.max(0, Math.min(SEVEN_TOUCH_SEQUENCE.length - 1, (Math.floor(Number(b.step) || 1)) - 1));
  const touch = SEVEN_TOUCH_SEQUENCE[stepIdx];
  const rendered = renderTouchEmail(touch, {
    origin: new URL(c.req.url).origin,
    campaignId: camp.id,
    sendId: "test-" + uid(),
    senderName: camp.sender_name,
    physicalAddress: camp.physical_address,
    unsubToken: "test-preview",
    prospect: { first_name: u.name.split(" ")[0], practice_name: p.name, state: "TX", specialty: camp.segment, doctor_count: p.doctor_count },
  });
  const fromAddr = c.env.OUTBOUND_FROM || `${camp.sender_name} <onboarding@resend.dev>`;
  const res = await sendViaResend(c.env, {
    from: fromAddr, to, replyTo: camp.reply_to,
    subject: `[TEST Touch ${touch.step}/7] ${rendered.subject}`, text: rendered.text, html: rendered.html, unsubUrl: rendered.unsubUrl,
  });
  return res.ok ? c.json({ ok: true, provider_id: res.id, step: touch.step, to }) : c.json({ ok: false, error: res.error }, 502);
});

// Public CAN-SPAM 1-click unsubscribe + open/click tracking
const handleUnsub = async (c: C) => {
  const token = c.req.param("token") ?? "";
  const row = await c.env.DB.prepare("SELECT id, email FROM campaign_prospects WHERE unsub_token=?").bind(token).first<any>();
  if (row) {
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT OR IGNORE INTO unsubscribes (email,reason) VALUES (?,?)").bind(row.email, "one_click_link"),
      c.env.DB.prepare("UPDATE campaign_prospects SET status='unsubscribed' WHERE email=?").bind(row.email),
    ]);
  }
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribed — PROclaim</title><link rel="stylesheet" href="/styles.css"></head><body><main class="wrap" style="max-width:540px;padding:64px 16px;text-align:center"><div class="card"><h1>You're unsubscribed</h1><p>We've removed your email from all PROclaim outbound campaigns permanently. You will not receive further follow-ups.</p><p><a class="btn ghost sm" href="/">Return to PROclaim</a></p></div></main></body></html>`);
};
app.get("/unsubscribe/:token", handleUnsub);
app.post("/unsubscribe/:token", handleUnsub);

app.get("/api/track/open/:file", async (c: C) => {
  const id = (c.req.param("file") ?? "").replace(/\.gif$/i, "");
  if (id && !id.startsWith("test-")) {
    c.executionCtx.waitUntil(
      c.env.DB.prepare("UPDATE email_sends SET opened_at=COALESCE(opened_at,datetime('now')) WHERE id=?").bind(id).run().catch(() => {})
    );
  }
  return new Response(TRANSPARENT_GIF, { headers: { "content-type": "image/gif", "cache-control": "no-store" } });
});

app.get("/api/track/click/:id", async (c: C) => {
  const id = c.req.param("id") ?? "";
  const target = c.req.query("u") ?? "/";
  const origin = new URL(c.req.url).origin;
  let safeUrl = origin + "/";
  try {
    const parsed = new URL(target, origin);
    if (parsed.origin === origin) safeUrl = parsed.toString();
  } catch {}
  if (id && !id.startsWith("test-")) {
    c.executionCtx.waitUntil(
      c.env.DB.prepare("UPDATE email_sends SET clicked_at=COALESCE(clicked_at,datetime('now')), opened_at=COALESCE(opened_at,datetime('now')) WHERE id=?").bind(id).run().catch(() => {})
    );
  }
  return c.redirect(safeUrl, 302);
});

// ---------- Ideal Client DB (WHO / WHERE / HOW gap-filling + sales engine) ----------
app.get("/api/icp/summary", async (c: C) => {
  const [totals, byTier, byGap, byRegion, byChannel, byStage, topStates, runs] = await Promise.all([
    c.env.DB.prepare(
      `SELECT COUNT(*) total,
              COUNT(DISTINCT state) states_covered,
              COALESCE(SUM(CASE WHEN decision_maker_name!='' THEN 1 ELSE 0 END),0) has_who,
              COALESCE(SUM(CASE WHEN address_line1!='' AND city!='' AND state!='' THEN 1 ELSE 0 END),0) has_where,
              COALESCE(SUM(CASE WHEN phone!='' THEN 1 ELSE 0 END),0) has_phone,
              COALESCE(SUM(CASE WHEN website!='' THEN 1 ELSE 0 END),0) has_website,
              COALESCE(SUM(CASE WHEN best_email!='' THEN 1 ELSE 0 END),0) has_email,
              COALESCE(SUM(est_annual_recoverable_cents),0) pipeline_cents
       FROM icp_clients`
    ).first<any>(),
    c.env.DB.prepare("SELECT icp_tier, COUNT(*) n FROM icp_clients GROUP BY icp_tier ORDER BY icp_tier").all(),
    c.env.DB.prepare("SELECT gap_status, COUNT(*) n FROM icp_clients GROUP BY gap_status ORDER BY n DESC").all(),
    c.env.DB.prepare("SELECT region, COUNT(*) n FROM icp_clients GROUP BY region ORDER BY n DESC").all(),
    c.env.DB.prepare("SELECT preferred_channel, COUNT(*) n FROM icp_clients GROUP BY preferred_channel ORDER BY n DESC").all(),
    c.env.DB.prepare("SELECT outreach_stage, COUNT(*) n FROM icp_clients GROUP BY outreach_stage ORDER BY n DESC").all(),
    c.env.DB.prepare("SELECT state, COUNT(*) n, SUM(CASE WHEN icp_tier='A' THEN 1 ELSE 0 END) tier_a FROM icp_clients GROUP BY state ORDER BY n DESC LIMIT 15").all(),
    c.env.DB.prepare("SELECT * FROM client_db_runs ORDER BY created_at DESC LIMIT 10").all(),
  ]);
  const total = Number(totals?.total || 0);
  const pct = (v: number) => (total ? Math.round((Number(v || 0) / total) * 100) : 0);
  return c.json({
    totals: {
      ...totals,
      who_pct: pct(totals?.has_who),
      where_pct: pct(totals?.has_where),
      phone_pct: pct(totals?.has_phone),
      website_pct: pct(totals?.has_website),
      email_pct: pct(totals?.has_email),
    },
    by_tier: byTier.results,
    by_gap: byGap.results,
    by_region: byRegion.results,
    by_channel: byChannel.results,
    by_stage: byStage.results,
    top_states: topStates.results,
    recent_runs: runs.results,
  });
});

app.get("/api/icp/clients", async (c: C) => {
  const conds: string[] = [];
  const binds: any[] = [];
  const state = c.req.query("state")?.toUpperCase().trim();
  const tier = c.req.query("tier")?.toUpperCase().trim();
  const gap = c.req.query("gap")?.trim();
  const stage = c.req.query("stage")?.trim();
  const segment = c.req.query("segment")?.trim();
  const q = c.req.query("q")?.trim();
  if (state) { conds.push("state=?"); binds.push(state); }
  if (tier) { conds.push("icp_tier=?"); binds.push(tier); }
  if (gap) { conds.push("gap_status=?"); binds.push(gap); }
  if (stage) { conds.push("outreach_stage=?"); binds.push(stage); }
  if (segment) { conds.push("segment=?"); binds.push(segment); }
  if (q) { conds.push("(organization_name LIKE ? OR city LIKE ? OR decision_maker_name LIKE ? OR best_email LIKE ?)"); binds.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
  const lim = Math.max(1, Math.min(250, Math.floor(Number(c.req.query("limit")) || 100)));
  const rows = (await c.env.DB.prepare(`SELECT * FROM icp_clients ${where} ORDER BY icp_score DESC, state ASC LIMIT ?`).bind(...binds, lim).all()).results;
  return c.json({ clients: rows });
});

app.post("/api/icp/harvest", async (c: C) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const states: string[] = Array.isArray(b.states) ? b.states.slice(0, 6) : [String(b.state || "TX")];
  const segment = String(b.segment || "Urgent Care").trim().slice(0, 80);
  const perState = Math.max(1, Math.min(30, Math.floor(Number(b.limit_per_state) || 15)));
  const all = (await Promise.all(states.map((st) => harvestNppesState(st, segment, perState)))).flat();
  const upserted = await upsertIcpClients(c.env.DB, all);
  await c.env.DB.prepare(
    "INSERT INTO client_db_runs (id,run_type,states_processed,records_upserted,gaps_filled) VALUES (?,?,?,?,?)"
  ).bind(uid(), "manual_harvest", states.map((s) => s.toUpperCase()).join(","), upserted, all.filter((x) => x.decision_maker_name && x.phone).length).run();
  return c.json({ ok: true, states: states.map((s) => s.toUpperCase()), segment, records_upserted: upserted });
});

app.patch("/api/icp/clients/:npi", async (c: C) => {
  const npi = c.req.param("npi") ?? "";
  const cur = await c.env.DB.prepare("SELECT * FROM icp_clients WHERE npi=?").bind(npi).first<any>();
  if (!cur) return c.json({ error: "not found" }, 404);
  const b = await c.req.json<any>().catch(() => ({}));
  const merged = computeWhoWhereHow({
    ...cur,
    decision_maker_name: b.decision_maker_name !== undefined ? String(b.decision_maker_name) : cur.decision_maker_name,
    decision_maker_title: b.decision_maker_title !== undefined ? String(b.decision_maker_title) : cur.decision_maker_title,
    phone: b.phone !== undefined ? String(b.phone) : cur.phone,
    website: b.website !== undefined ? String(b.website) : cur.website,
    domain: b.domain !== undefined ? String(b.domain) : cur.domain,
    best_email: b.best_email !== undefined ? String(b.best_email) : cur.best_email,
    email_confidence: b.best_email ? "manual" : cur.email_confidence,
    estimated_providers: b.estimated_providers !== undefined ? Number(b.estimated_providers) : cur.estimated_providers,
  });
  const stage = b.outreach_stage && ["new", "enriched", "enrolled", "contacted", "replied", "demo_booked", "won", "suppressed"].includes(b.outreach_stage)
    ? b.outreach_stage
    : cur.outreach_stage;
  const notes = b.notes !== undefined ? String(b.notes).slice(0, 1000) : cur.notes;
  await c.env.DB.prepare(
    `UPDATE icp_clients SET
      decision_maker_name=?, decision_maker_title=?, decision_maker_role=?, phone=?, website=?, domain=?,
      best_email=?, email_confidence=?, estimated_providers=?, icp_score=?, icp_tier=?, est_annual_recoverable_cents=?,
      credit_tier_cents=?, preferred_channel=?, recommended_hook=?, gap_status=?, outreach_stage=?, notes=?,
      last_enriched_at=datetime('now'), updated_at=datetime('now')
     WHERE npi=?`
  ).bind(
    merged.decision_maker_name, merged.decision_maker_title, merged.decision_maker_role, merged.phone, merged.website, merged.domain,
    merged.best_email, merged.email_confidence, merged.estimated_providers, merged.icp_score, merged.icp_tier, merged.est_annual_recoverable_cents,
    merged.credit_tier_cents, merged.preferred_channel, merged.recommended_hook, merged.gap_status, stage, notes ?? null, npi
  ).run();
  return c.json({ ok: true, client: { ...merged, outreach_stage: stage } });
});

app.post("/api/icp/enroll", async (c: C) => {
  const p = c.get("practice");
  const b = await c.req.json<any>().catch(() => ({}));
  const cid = String(b.campaign_id ?? "").trim();
  const camp = await c.env.DB.prepare("SELECT id FROM campaigns WHERE id=? AND practice_id=?").bind(cid, p.id).first();
  if (!camp) return c.json({ error: "Choose one of your campaigns first." }, 400);
  const conds = ["best_email!=''", "outreach_stage NOT IN ('enrolled','won','suppressed')"];
  const binds: any[] = [];
  if (b.tier) { conds.push("icp_tier=?"); binds.push(String(b.tier).toUpperCase()); }
  if (b.state) { conds.push("state=?"); binds.push(String(b.state).toUpperCase()); }
  const lim = Math.max(1, Math.min(250, Math.floor(Number(b.limit) || 100)));
  const ready = (await c.env.DB.prepare(
    `SELECT * FROM icp_clients WHERE ${conds.join(" AND ")} ORDER BY icp_score DESC LIMIT ?`
  ).bind(...binds, lim).all<any>()).results;

  let enrolled = 0;
  for (const cl of ready) {
    const sup = await c.env.DB.prepare("SELECT 1 x FROM unsubscribes WHERE email=?").bind(cl.best_email).first();
    if (sup) continue;
    const first = String(cl.decision_maker_name || "").split(/\s+/)[0] || null;
    const r = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO campaign_prospects (id,campaign_id,email,first_name,practice_name,state,city,npi,specialty,doctor_count,unsub_token)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(uid(), cid, cl.best_email, first, cl.organization_name, cl.state, cl.city, cl.npi, cl.segment, cl.estimated_providers, randomHex(16)).run();
    if (r.meta.changes) {
      enrolled++;
      await c.env.DB.prepare("UPDATE icp_clients SET outreach_stage='enrolled', updated_at=datetime('now') WHERE npi=?").bind(cl.npi).run();
    }
  }
  await c.env.DB.prepare(
    "INSERT INTO client_db_runs (id,run_type,states_processed,enrolled_count) VALUES (?,?,?,?)"
  ).bind(uid(), "auto_enroll", b.state ? String(b.state).toUpperCase() : "ALL", enrolled).run();
  return c.json({ ok: true, candidates: ready.length, enrolled });
});

app.get("/api/icp/export.csv", async (c: C) => {
  const rows = (await c.env.DB.prepare("SELECT * FROM icp_clients ORDER BY icp_score DESC LIMIT 1000").all<any>()).results;
  const q = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const hdr = ["npi", "organization_name", "segment", "icp_tier", "icp_score", "decision_maker_name", "decision_maker_title", "decision_maker_role", "city", "state", "region", "phone", "website", "best_email", "preferred_channel", "gap_status", "outreach_stage", "est_annual_recoverable_usd"].join(",");
  const lines = rows.map((r) => [
    r.npi, r.organization_name, r.segment, r.icp_tier, r.icp_score, r.decision_maker_name, r.decision_maker_title, r.decision_maker_role,
    r.city, r.state, r.region, r.phone, r.website, r.best_email, r.preferred_channel, r.gap_status, r.outreach_stage, Math.round((r.est_annual_recoverable_cents || 0) / 100),
  ].map(q).join(","));
  return new Response([hdr, ...lines].join("\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="proclaim-ideal-clients.csv"' },
  });
});

app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "not found" }, 404) : c.env.ASSETS.fetch(c.req.raw)));
app.onError((e, c) => { console.error(e); return c.json({ error: "Internal error" }, 500); });
export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      // Automatic GC of expired sessions and rate-limit buckets
      const nowSec = Math.floor(Date.now() / 1000);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(new Date().toISOString()),
        env.DB.prepare("DELETE FROM rate_limits WHERE reset_at <= ?").bind(nowSec),
      ]).catch(() => {});
      // Only run live external drip when a verified sending domain is configured in OUTBOUND_FROM
      if (env.OUTBOUND_FROM && !env.OUTBOUND_FROM.includes("onboarding@resend.dev")) {
        await processDueCampaignSends(env, "https://proclaim.zvalos.workers.dev", { maxSends: 100 });
      }
      // Rotating daily 2-state CMS NPPES refresh to keep the 50-state Ideal Client DB continuously fresh
      const dayIdx = Math.floor(Date.now() / 864e5) % US_STATES.length;
      const batchStates = [US_STATES[dayIdx], US_STATES[(dayIdx + 1) % US_STATES.length]];
      const recs = (await Promise.all(batchStates.map((st) => harvestNppesState(st, "Urgent Care", 12)))).flat();
      const n = await upsertIcpClients(env.DB, recs);
      await env.DB.prepare("INSERT INTO client_db_runs (id,run_type,states_processed,records_upserted) VALUES (?,?,?,?)")
        .bind(uid(), "cron_refresh", batchStates.join(","), n).run().catch(() => {});
    })());
  },
};
