// Server-rendered Programmatic SEO/AEO pages (12 CARC denial playbooks, 4 vertical ICP pages,
// and 2 viral free micro-tools: Instant X12 835 Decoder & AMA 2021 E/M Auditor).
// All dynamic values are escaped; zero external dependencies.

const h = (s: string) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export interface CarcGuide {
  slug: string;
  code: string;
  title: string;
  category: string;
  rate: string;
  summary: string;
  rootCauses: string[];
  prevention: string;
  appealSteps: string[];
  mcpTool: string;
  proclaimRule: string;
}

export const CARC_GUIDES: CarcGuide[] = [
  {
    slug: "carc-197", code: "197", title: "Precertification / Authorization / Notification Absent",
    category: "Pre-Authorization (3% Fee Tier)", rate: "3% fee tier",
    summary: "The payer denied the claim because required prior authorization or precertification was not on file for the billed procedure, imaging, or medication.",
    rootCauses: ["Auth number obtained but omitted from CMS-1500 Box 23 / 837P Loop 2300 REF*G1.", "Clinical urgency justified retro-authorization but no request was submitted within the payer window.", "Ordering provider billed a CPT requiring plan-specific auth without checking eligibility rules."],
    prevention: "PROclaim flags high-risk prior-auth CPTs and surfaces CARC 197 immediately upon 835 ingestion — charging only 3% on pre-auth recoveries.",
    appealSteps: ["Verify whether an existing authorization number exists in the EHR and resubmit as a corrected claim (Frequency Code 7) with REF*G1 populated.", "If no prior auth existed, submit a retroactive authorization request citing emergent/urgent clinical necessity with the signed visit note.", "Cite payer policy turnaround exceptions and attach peer-reviewed necessity support."],
    mcpTool: "parse_835 + draft_appeal", proclaimRule: "PREAUTH_CARCS (3% tier)",
  },
  {
    slug: "carc-50", code: "50", title: "Not Deemed a 'Medical Necessity' by the Payer",
    category: "Medical Necessity", rate: "High recovery rate",
    summary: "The payer accepted the procedure code syntax but rejected payment because the submitted ICD-10-CM diagnosis codes do not support medical necessity under NCD/LCD policy.",
    rootCauses: ["Generic or symptom-only diagnosis pointed to a diagnostic test (e.g., EKG, rapid strep, urine dipstick) instead of the confirmed clinical indication.", "Diagnosis pointer in Box 24E links to the wrong ICD-10 position.", "Missing clinical documentation linking symptoms, exam findings, and diagnostic plan."],
    prevention: "PROclaim's `scrub_claim` enforces Medicare NCD/LCD medical-necessity rules across in-office diagnostics AND verifies diagnosis pointers before the claim leaves your EHR.",
    appealSteps: ["Pull the encounter note via PROclaim and confirm documented signs, symptoms, and comorbidities supporting the ordered service.", "If a supported ICD-10 was documented in the chart but omitted from the claim, submit a corrected claim with the exact diagnosis pointer.", "For LCD disputes, generate a reconsideration letter quoting exact clinical note findings."],
    mcpTool: "scrub_claim + draft_appeal", proclaimRule: "dx_not_supported + dx_pointer_invalid",
  },
  {
    slug: "carc-16", code: "16", title: "Claim / Service Lacks Information or Has Submission / Billing Error(s)",
    category: "Missing Information / Front-End Scrubbing", rate: "100% preventable pre-submission",
    summary: "The catch-all rejection for missing or malformed claim fields — invalid NPI check digits, missing 7th ICD-10 characters, broken ZIP codes, missing taxonomy, or absent CLIA/NDC identifiers.",
    rootCauses: ["Injury/fracture ICD-10 codes missing the required 7th encounter character (A/D/S).", "CLIA-waived tests (87880, 87804, 81002) billed to Medicare without Modifier QW.", "Billing provider 9-digit ZIP missing or malformed, blank rendering taxonomy, or missing NDC on Medicaid J-codes."],
    prevention: "PROclaim's `scrub_claim` catches all 29 CMS-1500/837P and UB-04/837I completeness and format errors pre-submission — scoring 100% exact match across 2,000 synthetic claims.",
    appealSteps: ["Read accompanying RARC remark codes on the 835 to pinpoint the exact missing element.", "Run the claim through PROclaim `scrub_claim` to isolate every malformed box/loop in one pass.", "Transmit a clean corrected claim immediately — no formal appeal committee needed."],
    mcpTool: "scrub_claim", proclaimRule: "29 CMS-1500 / UB-04 edits",
  },
  {
    slug: "carc-97", code: "97", title: "Payment Included in the Allowance for Another Service / Procedure",
    category: "Bundling & Modifier 25 / NCCI", rate: "High urgent-care impact",
    summary: "The payer bundled your E/M visit or procedure into another same-day service because Modifier 25, Modifier 59/XS, or NCCI separation rules were missing or unsupported.",
    rootCauses: ["Office E/M (99202–99215) billed alongside a same-day minor procedure (nebulizer, laceration repair, splint, I&D, IM injection) without Modifier 25.", "NCCI Procedure-to-Procedure (PTP) column-1/column-2 pair submitted without a distinct procedural service modifier.", "Documentation did not clearly separate the evaluation and management decision-making from the procedure itself."],
    prevention: "PROclaim's `precheck_visit` automatically flags missing Modifier 25 on same-day procedures AND `scrub_claim` executes CMS NCCI PTP edit checks before submission.",
    appealSteps: ["Verify the visit note demonstrates a significant, separately identifiable E/M service above and beyond the usual pre/post-procedure work.", "Append Modifier 25 to the E/M CPT (or appropriate X{EPSU}/59 modifier where NCCI indicator = 1).", "Resubmit with the highlighted clinical note excerpt proving separate MDM."],
    mcpTool: "precheck_visit + scrub_claim", proclaimRule: "missing_modifier + ncci_ptp",
  },
  {
    slug: "carc-4", code: "4", title: "Procedure Code Inconsistent with Modifier or Required Modifier Missing",
    category: "Modifier Error", rate: "100% preventable",
    summary: "A modifier was applied to an ineligible CPT code (e.g., Modifier 25 on a non-E/M code) or a mandatory modifier (such as QW for CLIA-waived tests) was omitted.",
    rootCauses: ["Modifier 25 accidentally placed on a diagnostic lab or injection instead of the E/M line.", "Medicare/Medicaid CLIA-waived rapid tests submitted without Modifier QW.", "Bilateral or anatomical modifiers omitted where payer policy mandates laterality."],
    prevention: "PROclaim's `scrub_claim` runs `mod25_non_em` and `missing_qw` automatically on every CMS-1500 claim before transmission.",
    appealSteps: ["Audit Box 24D modifiers against CPT eligibility and payer CLIA rules.", "Remove invalid modifiers or append required QW/25/LT/RT modifiers.", "Submit a corrected claim referencing the original payer ICN."],
    mcpTool: "scrub_claim", proclaimRule: "mod25_non_em + missing_qw",
  },
  {
    slug: "carc-29", code: "29", title: "Time Limit for Filing Has Expired",
    category: "Timely Filing", rate: "Preventable via pre-submission monitoring",
    summary: "The payer received the claim past its contractual timely-filing window (90–180 days commercial, 12 months Medicare).",
    rootCauses: ["Claim stuck in clearinghouse rejection limbo without automated front-end scrubbing.", "Original claim sent to wrong payer ID and refiled late without proof of timely filing.", "Unworked 835 denials sitting in manual queues past reconsideration deadlines."],
    prevention: "PROclaim's `scrub_claim` flags `timely_filing` risks before submission and AI agents connected to `/mcp` work every 835 denial the day it arrives.",
    appealSteps: ["Retrieve clearinghouse 999/277CA acceptance report showing original timely submission date.", "Compile proof of original payer submission if coordination-of-benefits delay caused the late secondary filing.", "File a timely-filing reconsideration with timestamped EDI transmission proof."],
    mcpTool: "scrub_claim + draft_appeal", proclaimRule: "timely_filing",
  },
  {
    slug: "carc-18", code: "18", title: "Exact Duplicate Claim / Service",
    category: "Duplicate Submission", rate: "100% preventable",
    summary: "The payer rejected the claim or service line as an exact duplicate of a previously processed claim or duplicate line within the same claim.",
    rootCauses: ["Identical CPT/date-of-service line entered twice on the same CMS-1500 without distinct-service modifier or combined units.", "Unpaid claim re-sent as an original submission (Frequency 1) instead of a corrected claim (Frequency 7) or appeal.", "Repeat same-day test (e.g., two EKGs or repeat flu/strep) lacking Modifier 76/91."],
    prevention: "PROclaim's `scrub_claim` detects `duplicate_line` collisions before transmission so true repeat procedures get proper units/modifiers and accidental duplicates never ship.",
    appealSteps: ["Check whether the prior claim already paid; if so, adjust off the accidental duplicate.", "If genuinely distinct repeat services occurred same day, append Modifier 76 or 91 with time-stamped clinical documentation.", "If correcting a prior denial, resubmit with Frequency Code 7 and the original ICN."],
    mcpTool: "scrub_claim", proclaimRule: "duplicate_line",
  },
  {
    slug: "carc-96", code: "96", title: "Non-Covered Charge(s)",
    category: "Coverage / Benefit Exclusion", rate: "Requires contract & coding review",
    summary: "The billed CPT/HCPCS code is excluded under the patient's benefit plan or was billed under a non-covered screening/preventive code instead of a diagnostic code.",
    rootCauses: ["Diagnostic service accidentally coded with a routine screening ICD-10.", "Outpatient UB-04 revenue code billed without the required HCPCS/CPT code.", "Service excluded from plan benefits without an Advance Beneficiary Notice (ABN)."],
    prevention: "PROclaim checks UB-04 `missing_hcpcs` and medical necessity mappings before submission so covered diagnostic services are never miscoded as non-covered screening.",
    appealSteps: ["Confirm whether the service was diagnostic rather than routine screening and correct ICD-10 if supported by the chart.", "Check payer fee schedule for covered equivalent HCPCS codes.", "Verify whether a signed ABN allows patient billing if truly non-covered."],
    mcpTool: "scrub_claim + draft_appeal", proclaimRule: "missing_hcpcs + dx_not_supported",
  },
  {
    slug: "carc-27", code: "27", title: "Expenses Incurred After Coverage Terminated",
    category: "Eligibility / Coverage", rate: "Requires eligibility verification",
    summary: "The patient's policy terminated prior to the Date of Service (DOS).",
    rootCauses: ["Patient changed employers or Medicaid redetermination lapsed without front-desk re-verification.", "Claim billed to old plan ID on file instead of active replacement coverage.", "Date of Service typo placed encounter outside active coverage dates."],
    prevention: "PROclaim maps CARC 27 automatically upon 835 ingestion and routes eligibility re-check tasks directly to your MCP workflow.",
    appealSteps: ["Run a real-time 270/271 eligibility check across secondary payers and state Medicaid portals.", "Verify DOS accuracy against the clinical encounter note.", "Bill active replacement coverage or route to patient responsibility with clear notice."],
    mcpTool: "parse_835 + update_claim_status", proclaimRule: "CARC_MAP['27']",
  },
  {
    slug: "carc-31", code: "31", title: "Patient Cannot Be Identified as Our Insured",
    category: "Demographics / Member ID", rate: "100% preventable",
    summary: "The payer could not match the member ID, subscriber name, DOB, or relationship on the submitted 837 claim.",
    rootCauses: ["Blank or transposed subscriber Member ID in Box 1a.", "Patient DOB entered after Date of Service or mismatched against payer enrollment file.", "Missing patient demographics or wrong payer ID routed claim to the wrong affiliate."],
    prevention: "PROclaim's `scrub_claim` enforces `missing_member_id`, `dob_after_dos`, `missing_demographics`, and `missing_payer_id` before any 837 leaves the practice.",
    appealSteps: ["Compare insurance card scan against Box 1a Member ID, spelling, DOB, and payer ID.", "Correct demographic or payer routing error and transmit a clean claim immediately.", "Attach copy of insurance card if payer portal requires enrollment reconciliation."],
    mcpTool: "scrub_claim", proclaimRule: "missing_member_id + dob_after_dos + missing_demographics",
  },
  {
    slug: "carc-109", code: "109", title: "Claim Not Covered by This Payer / Contractor",
    category: "Payer Routing / COB", rate: "High recovery rate",
    summary: "The claim was transmitted to the wrong payer, wrong Medicare Advantage plan, or wrong regional MAC contractor.",
    rootCauses: ["Traditional Medicare billed when patient switched to a Medicare Advantage (Part C) plan.", "Wrong Payer ID selected in EHR clearinghouse table.", "Workers' comp or auto-injury claim accidentally routed to commercial health insurance."],
    prevention: "PROclaim flags `missing_payer_id` pre-submission and categorizes CARC 109 immediately on 835 ingest for rapid rerouting.",
    appealSteps: ["Verify active primary payer / Medicare Advantage carrier via 270/271 eligibility.", "Update payer ID in practice management and transmit directly to the correct carrier.", "Include original rejection timestamp if secondary timely filing approaches."],
    mcpTool: "parse_835 + list_claims", proclaimRule: "missing_payer_id + CARC_MAP['109']",
  },
  {
    slug: "carc-204", code: "204", title: "Service / Equipment / Drug Not Covered Under Patient's Benefit Plan",
    category: "Benefit Exclusion / NDC / Units", rate: "Requires J-code & MUE audit",
    summary: "The billed drug, DME, or in-clinic supply was rejected as non-covered or improperly coded under the plan's drug/supply rules.",
    rootCauses: ["Medicaid J-code drug line submitted without a valid 11-digit NDC.", "Drug units exceeded CMS Medically Unlikely Edits (MUE) threshold.", "Supply billed with an unbundled code instead of payer-covered HCPCS."],
    prevention: "PROclaim's `scrub_claim` enforces `missing_ndc` on Medicaid drug lines AND runs CMS MUE unit limits (`mue_exceeded`) before submission.",
    appealSteps: ["Verify J-code, NDC format (11 digits, no hyphens), and unit-of-measure math against the MAR/visit note.", "Check MUE limits and resubmit corrected units/NDC if malformed.", "For true plan exclusions, confirm patient benefit rules and appeal if medically necessary formulary exception applies."],
    mcpTool: "scrub_claim + draft_appeal", proclaimRule: "missing_ndc + mue_exceeded",
  },
];

export interface VerticalPage {
  slug: string;
  badge: string;
  headline: string;
  subhead: string;
  painPoints: { title: string; body: string }[];
  proofStat: string;
  proofLabel: string;
  mcpSnippet: string;
  defaultDoctors: number;
  ctaLabel: string;
}

export const VERTICAL_PAGES: VerticalPage[] = [
  {
    slug: "urgent-care",
    badge: "PROclaim for Urgent Care Groups",
    headline: "Stop losing $40,000+ per provider to under-coded visits and unbilled procedures.",
    subhead: "Urgent care runs on thin margins and high encounter velocity. PROclaim audits every visit note against AMA 2021 E/M rules, catches missed rapid tests, nebulizers, splints, lacerations, and IM injections — and scrubs every CMS-1500 before it hits the clearinghouse.",
    painPoints: [
      { title: "Invisible Front-End Leakage", body: "In our 1,000-claim synthetic benchmark, 116 under-coded visits and $5,326 in unbilled add-ons never showed up on any 835 remittance. Clearinghouses never catch them — PROclaim catches 100%." },
      { title: "Modifier 25 & CLIA QW Rejections", body: "Same-day procedures without -25 trigger CARC 97 bundling; Medicare rapid strep/flu/UA without -QW triggers instant CARC 4/16 rejections. PROclaim catches both before submission." },
      { title: "Bidirectional Audit Protection", body: "Flags over-coded viral URIs billed at 99214 just as strictly as under-coded asthma exacerbations, quoting the exact chart sentence for every suggestion." },
    ],
    proofStat: "100%",
    proofLabel: "Exact match, precision & recall on 2,000 synthetic urgent-care & primary-care claims",
    mcpSnippet: `// AI agent audits an urgent care chart via POST /mcp
{
  "method": "tools/call",
  "params": {
    "name": "precheck_visit",
    "arguments": {
      "visit_id": "UC-8841", "patient_type": "established",
      "billed": ["99213"], "minutes": 32,
      "note": "Asthma exacerbation, moderate. DuoNeb nebulizer given in clinic. Prednisone 40mg x5d."
    }
  }
}
// → Flags: under_coded (99214), missed_addon (94640), missing_modifier (99213-25)`,
    defaultDoctors: 5,
    ctaLabel: "Claim $5,000 Urgent Care Credit →",
  },
  {
    slug: "primary-care",
    badge: "PROclaim for Primary Care & Family Medicine",
    headline: "Get paid for the complexity you actually manage — without audit anxiety.",
    subhead: "Independent primary care clinics juggle multi-chronic patients, refills, labs, and pediatric workups. PROclaim reads the clinical context, verifies AMA 2021 MDM & time, protects against over-coding, and automates denied-claim appeals.",
    painPoints: [
      { title: "Multi-Chronic MDM Recognition", body: "Correctly evaluates 2+ stable chronic conditions, acute systemic illness, independent historians (pediatrics), send-out labs, and prescription drug management." },
      { title: "Negation-Aware Chart Intelligence", body: "Understands 'rapid strep not performed, patient declined' and 'no fever' — eliminating false-positive coding flags that waste clinician time." },
      { title: "Zero Upfront Software Tax", body: "No per-seat EHR add-on fees. 3% on denied pre-auth claims + ⅓ on other denials, matched dollar-for-dollar with up to $5,000 in year-end credit." },
    ],
    proofStat: "$0",
    proofLabel: "Upfront cost · up to $5,000 year-end matching protocol credit through Dec 31, 2026",
    mcpSnippet: `// Pediatric febrile UTI + IM Rocephin verified via POST /mcp
{
  "supported_em": "99214",
  "mdm": { "problems": "moderate", "data": "low", "risk": "moderate", "level": "moderate" },
  "flags": [
    { "type": "under_coded", "code": "99214" },
    { "type": "missed_addon", "code": "96372" },
    { "type": "missed_addon", "code": "J0696" },
    { "type": "missing_modifier", "code": "99213-25" }
  ]
}`,
    defaultDoctors: 3,
    ctaLabel: "Claim up to $5,000 Practice Credit →",
  },
  {
    slug: "rcm-agencies",
    badge: "PROclaim for RCM & Medical Billing Companies",
    headline: "Turn every biller into a 10x AI-assisted revenue recovery operator.",
    subhead: "Stop burning margin on manual X12 835 spreadsheets and hand-typed reconsideration letters. Plug Claude or your internal RCM agents directly into PROclaim to parse 835s, triage CARCs, scrub 837P/837I claims, and draft appeals in seconds.",
    painPoints: [
      { title: "Automated 835 Ingestion & Triage", body: "Push raw X12 835 remittances via `POST /api/ingest` or `parse_835` MCP tool. Contractual write-offs (CARC 45) are automatically filtered from actionable denials." },
      { title: "5-Minute Client Onboarding", body: "Generate a 7-day AES-GCM encrypted EZ Quick Connect link for each client practice's EHR or clearinghouse — zero VPNs, zero IT tickets." },
      { title: "CMS-1500 & UB-04 Scrubber", body: "29 deterministic front-end edits + runtime CMS NCCI PTP and MUE loaders catch errors before clearinghouse rejection." },
    ],
    proofStat: "10 Tools",
    proofLabel: "Native Streamable HTTP MCP tools built for autonomous & human-in-the-loop RCM workflows",
    mcpSnippet: `# Connect Claude Code or your RCM agent in 1 command
claude mcp add --transport http proclaim \\
  https://proclaim.zvalos.workers.dev/mcp \\
  --header "Authorization: Bearer dop_<token>"

# Tools ready immediately:
# precheck_visit · scrub_claim · parse_835 · draft_appeal · list_claims · update_claim_status`,
    defaultDoctors: 10,
    ctaLabel: "Launch RCM Partner Account ($5,000 Credit) →",
  },
  {
    slug: "ai-ehr-builders",
    badge: "PROclaim for Healthcare AI, Scribes & EHR Builders",
    headline: "Don't let your LLM hallucinate CPT codes. Give it a deterministic Medical Context Model.",
    subhead: "Ambient AI scribes and clinical copilots excel at prose — not AMA 2021 MDM tables, Luhn NPIs, ICD-10 7th characters, or CMS-1500/UB-04 payer rules. Connect your agents to PROclaim over Streamable HTTP JSON-RPC 2.0 in five minutes.",
    painPoints: [
      { title: "Native Model Context Protocol", body: "Standard Streamable HTTP JSON-RPC 2.0 (`POST /mcp`) with machine-readable discovery at `/.well-known/mcp.json` and `/llms.txt`." },
      { title: "Explainable Evidence Quotes", body: "Every flag returns the exact substring from the clinical note or claim field — ready to render inline in your scribe or EHR UI for clinician sign-off." },
      { title: "Stateless Verification + Zero Vendor Lock-In", body: "`precheck_visit` and `scrub_claim` are 100% stateless with sub-10ms edge latency on Cloudflare Workers. Load licensed CMS NCCI/MUE tables at runtime." },
    ],
    proofStat: "< 10ms",
    proofLabel: "Deterministic edge execution on Cloudflare Workers · 0 hallucinated codes",
    mcpSnippet: `// Machine-readable discovery: GET /.well-known/mcp.json
{
  "name": "PROclaim",
  "transport": "streamable-http",
  "endpoint": "https://proclaim.zvalos.workers.dev/mcp",
  "tools": ["precheck_visit", "scrub_claim", "parse_835", "draft_appeal", "..."]
}`,
    defaultDoctors: 3,
    ctaLabel: "Get MCP Developer Access →",
  },
];

const SHELL_CSS = `
:root{--bg:#fff;--surface:#f5f7fa;--card:#fff;--ink:#0b1220;--sub:#334155;--muted:#64748b;--line:#e2e8f0;--teal:#0b7f86;--teal-lt:#e6f6f7;--amber:#d97706;--obsidian:#0a101d;--obs-card:#11192b;--obs-line:#1e2a42;--ff-serif:'DM Serif Display',Georgia,serif;--ff-sans:'DM Sans',system-ui,sans-serif;--ff-mono:'JetBrains Mono',ui-monospace,monospace}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#090e18;--surface:#101726;--card:#141d2f;--ink:#f1f5f9;--sub:#cbd5e1;--muted:#94a3b8;--line:#223049;--teal:#2dd4db;--teal-lt:#0d2b30;--amber:#fbbf24}}
:root[data-theme="dark"]{--bg:#090e18;--surface:#101726;--card:#141d2f;--ink:#f1f5f9;--sub:#cbd5e1;--muted:#94a3b8;--line:#223049;--teal:#2dd4db;--teal-lt:#0d2b30;--amber:#fbbf24}
*{box-sizing:border-box}body{margin:0;font:16px/1.6 var(--ff-sans);background:var(--bg);color:var(--ink)}
a{color:var(--teal)}h1,h2,h3{font-family:var(--ff-serif);font-weight:400;line-height:1.15;margin:0 0 .45em}
.wrap{max-width:1060px;margin:0 auto;padding:0 24px}
header.hdr{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--bg) 92%,transparent);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
header.hdr .wrap{display:flex;align-items:center;gap:16px;min-height:64px;flex-wrap:wrap;padding-block:8px}
.logo{font-weight:800;font-size:1.18rem;color:var(--ink);text-decoration:none;display:inline-flex;align-items:center;gap:7px}.logo em{font-style:normal;color:var(--teal)}
.pill{font:600 .7rem var(--ff-mono);text-transform:uppercase;letter-spacing:.07em;padding:3px 8px;border-radius:6px;background:var(--teal-lt);color:var(--teal);white-space:nowrap;flex-shrink:0}
nav{display:flex;gap:4px;flex:1;flex-wrap:wrap}nav a{color:var(--muted);text-decoration:none;font-weight:500;font-size:.9rem;padding:6px 10px;border-radius:8px}nav a:hover{background:var(--surface);color:var(--ink)}
.btn{display:inline-flex;align-items:center;gap:8px;font:600 .92rem var(--ff-sans);padding:10px 18px;border-radius:11px;border:0;cursor:pointer;text-decoration:none;white-space:nowrap}
.btn-teal{background:var(--teal);color:#fff}.btn-amber{background:var(--amber);color:#1a1100}.btn-outline{background:transparent;color:var(--ink);border:1.5px solid var(--line)}
.hero-m{padding:56px 0 44px;border-bottom:1px solid var(--line);background:radial-gradient(800px 340px at 85% 0%,color-mix(in srgb,var(--teal) 10%,transparent),transparent 70%),var(--bg)}
.hero-m h1{font-size:clamp(2rem,4.4vw,3.3rem);max-width:820px;margin-top:12px}
.lead{font-size:1.05rem;color:var(--sub);max-width:720px;margin:0 0 24px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:18px}
.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px}
.card h3{font-family:var(--ff-sans);font-weight:700;font-size:1.05rem}
.dark-box{background:var(--obsidian);color:#e2e8f0;border:1px solid var(--obs-line);border-radius:16px;padding:22px;overflow-x:auto}
pre,code{font-family:var(--ff-mono);font-size:.82rem}pre{margin:0;white-space:pre-wrap;word-break:break-word}
.sec{padding:44px 0}.cta-bar{background:var(--obsidian);color:#fff;border-radius:18px;padding:34px 28px;display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap;margin:32px 0}
.cta-bar p{color:#94a3b8;margin:6px 0 0;max-width:560px}
ul.chk{padding-left:20px;margin:10px 0 0}ul.chk li{margin-bottom:8px;color:var(--sub)}
footer{padding:28px 0;border-top:1px solid var(--line);color:var(--muted);font-size:.83rem;margin-top:32px}
footer .wrap{display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px}
.profile-menu{position:relative}.profile-btn{display:inline-flex;align-items:center;gap:8px;background:transparent;border:1.5px solid var(--line);border-radius:999px;padding:4px 10px 4px 4px;cursor:pointer;color:var(--ink);font:600 .86rem var(--ff-sans)}.profile-btn:hover{border-color:var(--teal)}.profile-avatar{width:28px;height:28px;border-radius:50%;background:var(--teal);color:#fff;display:grid;place-items:center;font-weight:800;font-size:.76rem}.profile-dropdown{position:absolute;right:0;top:calc(100% + 8px);min-width:230px;background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:0 16px 40px rgba(7,15,28,.2);padding:8px;z-index:40}.profile-header{padding:8px 10px 10px;border-bottom:1px solid var(--line);margin-bottom:6px}.profile-header strong{display:block;font-size:.9rem}.profile-header small{display:block;color:var(--muted);font-size:.78rem;word-break:break-all}.profile-item{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border:0;background:transparent;color:var(--ink);text-decoration:none;border-radius:9px;font:500 .88rem var(--ff-sans);cursor:pointer;text-align:left}.profile-item:hover{background:var(--surface);color:var(--teal)}.profile-sep{height:1px;background:var(--line);margin:6px 0}.profile-item.danger{color:#dc2626}
`;

function layout({
  title, description, path, origin, body, jsonLd, extraScript = "",
}: {
  title: string; description: string; path: string; origin: string; body: string; jsonLd?: unknown; extraScript?: string;
}) {
  const url = `${origin}${path}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(title)}</title>
<meta name="description" content="${h(description)}">
<link rel="canonical" href="${h(url)}">
<link rel="alternate" type="text/plain" title="LLMs.txt" href="/llms.txt">
<link rel="alternate" type="text/plain" title="LLMs Full" href="/llms-full.txt">
<link rel="icon" href="/favicon.ico">
<meta property="og:type" content="website">
<meta property="og:url" content="${h(url)}">
<meta property="og:title" content="${h(title)}">
<meta property="og:description" content="${h(description)}">
<meta property="og:image" content="${h(origin)}/og-card.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${h(title)}">
<meta name="twitter:description" content="${h(description)}">
<meta name="twitter:image" content="${h(origin)}/og-card.jpg">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=DM+Serif+Display:ital@0;1&family=JetBrains+Mono:wght@400;500;600&display=swap">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ""}
<style>${SHELL_CSS}</style>
</head>
<body>
<header class="hdr"><div class="wrap">
  <a class="logo" href="/"><span><em>PRO</em>claim</span></a>
  <nav>
    <a href="/denials">CARC Guides</a>
    <a href="/tools/835-decoder">835 Decoder</a>
    <a href="/tools/em-calculator">E/M Auditor</a>
    <a href="/for/urgent-care">Solutions</a>
    <a href="/protocol">Protocol</a>
  </nav>
  <div id="m-auth" style="display:flex;gap:8px;align-items:center">
    <a class="btn btn-outline" href="/login">Log in</a>
    <a class="btn btn-teal" href="/signup">Claim $5,000 Credit</a>
  </div>
</div></header>
${body}
<footer><div class="wrap">
  <span>© 2026 PROclaim · Medical Context Protocol &amp; Model — We're not a feature, we're a category.</span>
  <span style="display:flex;gap:14px;flex-wrap:wrap">
    <a href="/denials">Denial Guides</a>
    <a href="/tools/835-decoder">Free 835 Decoder</a>
    <a href="/tools/em-calculator">Free E/M Auditor</a>
    <a href="/for/urgent-care">Urgent Care</a>
    <a href="/for/ai-ehr-builders">AI Builders</a>
    <a href="/llms.txt">llms.txt</a>
  </span>
</div></footer>
<script>
{const t=localStorage.getItem("proclaim_theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t;}
const _qs=new URLSearchParams(location.search);
if(_qs.get("ref"))localStorage.setItem("proclaim_ref",_qs.get("ref"));
fetch("/api/events",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({event:"page_view",page:location.pathname,referrer:document.referrer||"",utm_source:_qs.get("utm_source")||"",utm_campaign:_qs.get("utm_campaign")||""}),keepalive:true}).catch(()=>{});
fetch("/api/me",{credentials:"same-origin"}).then(r=>r.ok?r.json():null).then(d=>{if(!d||!d.user)return;const u=d.user,p=String(u.name||u.email||"U").trim().split(/\s+/).filter(Boolean),ini=p.length>=2?(p[0][0]+p[p.length-1][0]).toUpperCase():p[0].slice(0,2).toUpperCase(),e=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])),slot=document.getElementById("m-auth");if(!slot)return;slot.innerHTML=\`<div class="profile-menu" id="mpm"><button class="profile-btn" id="mpb" type="button" aria-haspopup="menu" aria-expanded="false"><span class="profile-avatar">\${e(ini)}</span>▾</button><div class="profile-dropdown" id="mpd" role="menu" hidden><div class="profile-header"><strong>\${e(u.name)}</strong><small>\${e(u.email)}</small></div><a class="profile-item" href="/settings">Settings</a><a class="profile-item" href="/billing">Billing &amp; Invoices</a><a class="profile-item" href="/dashboard">Dashboard</a><a class="profile-item" href="/clients">Ideal Client DB</a><a class="profile-item" href="/campaigns">Email Campaigns</a><a class="profile-item" href="/growth">Growth &amp; Referrals</a><div class="profile-sep"></div><button class="profile-item danger" id="mpl" type="button">Log out</button></div></div>\`;const b=document.getElementById("mpb"),dr=document.getElementById("mpd"),w=document.getElementById("mpm");b.onclick=ev=>{ev.stopPropagation();dr.hidden=!dr.hidden;b.setAttribute("aria-expanded",String(!dr.hidden));};document.addEventListener("click",ev=>{if(!w.contains(ev.target)){dr.hidden=true;b.setAttribute("aria-expanded","false");}});document.getElementById("mpl").onclick=async()=>{await fetch("/api/auth/logout",{method:"POST",credentials:"same-origin"});location.reload();};}).catch(()=>{});
${extraScript}
</script>
</body>
</html>`;
}

export function renderDenialsIndex(origin: string) {
  const cards = CARC_GUIDES.map((g) => `
    <a class="card" href="/denials/${h(g.slug)}" style="text-decoration:none;color:inherit;display:block">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
        <span class="pill">CARC ${h(g.code)}</span>
        <span style="font-size:.78rem;color:var(--muted)">${h(g.rate)}</span>
      </div>
      <h3 style="margin-bottom:6px">${h(g.title)}</h3>
      <p style="margin:0;color:var(--muted);font-size:.9rem">${h(g.summary)}</p>
    </a>`).join("");

  return layout({
    title: "CARC Denial Code Playbooks & Appeal Guides — PROclaim",
    description: "Fix and prevent the 12 highest-cost medical claim CARC denials (197, 50, 16, 97, 4, 29, 18, 96, 27, 31, 109, 204) with PROclaim.",
    path: "/denials",
    origin,
    body: `
    <section class="hero-m"><div class="wrap">
      <span class="pill">PROclaim · Denial Recovery Encyclopedia</span>
      <h1>Medical Claim CARC Denial Playbooks</h1>
      <p class="lead">Root causes, pre-submission prevention rules, reconsideration appeal checklists, and exact MCP tool calls for the 12 most expensive payer denial codes.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a class="btn btn-amber" href="/tools/835-decoder">Decode an X12 835 Free →</a>
        <a class="btn btn-teal" href="/signup">Claim up to $5,000 Credit</a>
      </div>
    </div></section>
    <main class="wrap sec">
      <div class="grid3">${cards}</div>
      <div class="cta-bar">
        <div>
          <h2 style="color:#fff;margin-bottom:4px">Stop chasing CARC codes manually.</h2>
          <p>Connect Claude or your EHR to PROclaim to scrub claims before submission and automate 835 appeals after. $0 upfront, up to $5,000 matching credit.</p>
        </div>
        <a class="btn btn-amber" href="/signup">Get Protocol Access →</a>
      </div>
    </main>`,
  });
}

export function renderCarcGuide(g: CarcGuide, origin: string) {
  const others = CARC_GUIDES.filter((x) => x.code !== g.code).slice(0, 4)
    .map((x) => `<a class="card" href="/denials/${h(x.slug)}" style="text-decoration:none;color:inherit"><span class="pill">CARC ${h(x.code)}</span><h3 style="margin-top:8px">${h(x.title)}</h3></a>`).join("");

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      { "@type": "Question", name: `What does CARC ${g.code} mean on a medical claim?`, acceptedAnswer: { "@type": "Answer", text: `${g.title}: ${g.summary}` } },
      { "@type": "Question", name: `How do you prevent and appeal CARC ${g.code} denials?`, acceptedAnswer: { "@type": "Answer", text: `${g.prevention} Appeal steps: ${g.appealSteps.join(" ")}` } },
    ],
  };

  return layout({
    title: `CARC ${g.code} Denial Code (${g.title}) — Prevention & Appeal Guide | PROclaim`,
    description: `How to fix, appeal, and prevent CARC ${g.code} (${g.title}) medical claim denials automatically with PROclaim.`,
    path: `/denials/${g.slug}`,
    origin,
    jsonLd,
    body: `
    <section class="hero-m"><div class="wrap">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <a href="/denials" style="font-size:.86rem;text-decoration:none">← All CARC Guides</a>
        <span class="pill">CARC ${h(g.code)}</span>
        <span class="pill">${h(g.category)}</span>
      </div>
      <h1>CARC ${h(g.code)}: ${h(g.title)}</h1>
      <p class="lead">${h(g.summary)}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a class="btn btn-amber" href="/tools/835-decoder">Paste 835 &amp; Auto-Draft Appeal →</a>
        <a class="btn btn-teal" href="/signup?utm_source=seo&utm_campaign=${h(g.slug)}">Automate CARC ${h(g.code)} Recovery ($0 Upfront)</a>
      </div>
    </div></section>
    <main class="wrap sec">
      <div class="grid2">
        <div class="card">
          <h3>Top Root Causes</h3>
          <ul class="chk">${g.rootCauses.map((r) => `<li>${h(r)}</li>`).join("")}</ul>
        </div>
        <div class="card">
          <h3>Step-by-Step Appeal &amp; Resolution</h3>
          <ul class="chk">${g.appealSteps.map((r) => `<li>${h(r)}</li>`).join("")}</ul>
        </div>
      </div>

      <div class="card" style="margin-top:20px">
        <span class="pill">Pre-Submission Prevention · PROclaim</span>
        <h2 style="margin-top:10px">Catch CARC ${h(g.code)} before the claim leaves your EHR.</h2>
        <p style="color:var(--sub)">${h(g.prevention)}</p>
        <div class="dark-box" style="margin-top:14px"><pre>// PROclaim Tool: ${h(g.mcpTool)} · Rule: ${h(g.proclaimRule)}
POST ${h(origin)}/mcp
Authorization: Bearer dop_&lt;your-token&gt;

{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": {
    "name": "parse_835",
    "arguments": { "edi_text": "CLP*CLM-101*4*380.00*0.00*0.00*12*ICN101~CAS*CO*${h(g.code)}*380.00~", "import": true }
  }
}</pre></div>
      </div>

      <div class="cta-bar">
        <div>
          <h2 style="color:#fff;margin-bottom:4px">Recover CARC ${h(g.code)} denials automatically.</h2>
          <p>3% on denied pre-auth claims (CARC 15/197/198) + ⅓ on all other denials, matched dollar-for-dollar with up to $5,000 in year-end credit.</p>
        </div>
        <a class="btn btn-amber" href="/signup?utm_source=seo&utm_campaign=${h(g.slug)}">Claim up to $5,000 Credit →</a>
      </div>

      <h2 style="margin-top:36px">More CARC Denial Playbooks</h2>
      <div class="grid2" style="margin-top:14px">${others}</div>
    </main>`,
  });
}

export function renderVerticalPage(v: VerticalPage, origin: string) {
  const navLinks = VERTICAL_PAGES.map((x) =>
    `<a class="btn ${x.slug === v.slug ? "btn-teal" : "btn-outline"}" href="/for/${h(x.slug)}" style="font-size:.82rem;padding:7px 12px">${h(x.badge.replace("PROclaim for ", ""))}</a>`
  ).join("");

  return layout({
    title: `${v.badge} — PROclaim`,
    description: v.subhead,
    path: `/for/${v.slug}`,
    origin,
    body: `
    <section class="hero-m"><div class="wrap">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px">${navLinks}</div>
      <span class="pill">${h(v.badge)}</span>
      <h1>${h(v.headline)}</h1>
      <p class="lead">${h(v.subhead)}</p>
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        <a class="btn btn-amber" href="/signup?doctors=${v.defaultDoctors}&utm_source=vertical&utm_campaign=${h(v.slug)}">${h(v.ctaLabel)}</a>
        <a class="btn btn-teal" href="/#live-model">Test Live Model</a>
        <a class="btn btn-outline" href="/#roi">Calculate Practice ROI</a>
      </div>
    </div></section>
    <main class="wrap sec">
      <div class="grid3">
        ${v.painPoints.map((p) => `<div class="card"><h3>${h(p.title)}</h3><p style="margin:0;color:var(--sub);font-size:.94rem">${h(p.body)}</p></div>`).join("")}
      </div>

      <div class="grid2" style="margin-top:24px;align-items:stretch">
        <div class="dark-box"><pre>${h(v.mcpSnippet)}</pre></div>
        <div class="card" style="display:flex;flex-direction:column;justify-content:center">
          <span class="pill">Verified Benchmark</span>
          <div style="font-family:var(--ff-serif);font-size:3.2rem;color:var(--teal);line-height:1;margin:10px 0">${h(v.proofStat)}</div>
          <p style="color:var(--sub);margin-bottom:20px">${h(v.proofLabel)}</p>
          <a class="btn btn-teal" href="/signup?doctors=${v.defaultDoctors}&utm_source=vertical&utm_campaign=${h(v.slug)}">${h(v.ctaLabel)}</a>
        </div>
      </div>
    </main>`,
  });
}

export function render835DecoderPage(origin: string) {
  return layout({
    title: "Free X12 835 ERA Remittance Decoder & Appeal Generator — PROclaim",
    description: "Paste any synthetic or de-identified X12 835 EDI remittance file to instantly decode CARC denial codes, dollars at risk, and draft reconsideration appeals. Free, stateless, zero retention.",
    path: "/tools/835-decoder",
    origin,
    body: `
    <section class="hero-m"><div class="wrap">
      <span class="pill">Free Viral Tool · Stateless · Zero Retention</span>
      <h1>Instant X12 835 ERA Remittance Decoder</h1>
      <p class="lead">Paste raw X12 835 EDI text (synthetic or de-identified only — never paste real PHI) to parse every denied claim, filter out contractual CARC 45 adjustments, calculate dollars at risk, and preview a reconsideration appeal letter.</p>
    </div></section>
    <main class="wrap sec">
      <div class="grid2" style="align-items:start">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px">
            <h3 style="margin:0">Raw X12 835 Input</h3>
            <button class="btn btn-outline" id="load-sample" type="button" style="font-size:.8rem;padding:6px 12px">Load Sample 835</button>
          </div>
          <textarea id="edi" style="width:100%;min-height:220px;font-family:var(--ff-mono);font-size:.8rem;padding:12px;border-radius:10px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink)"></textarea>
          <div style="display:flex;gap:10px;align-items:center;margin-top:12px;flex-wrap:wrap">
            <button class="btn btn-teal" id="run-835" type="button">Decode 835 Now →</button>
            <span style="font-size:.8rem;color:var(--muted)">Calls live <code>POST /api/demo/parse835</code> · nothing stored</span>
          </div>
        </div>
        <div class="dark-box" id="out-835">
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--obs-line);padding-bottom:10px;margin-bottom:12px;font-family:var(--ff-mono);font-size:.78rem;color:#94a3b8">
            <span>Decoded Denials</span>
            <span id="tot-835">Ready</span>
          </div>
          <div id="rows-835"></div>
          <div id="appeal-box" hidden style="margin-top:14px;padding-top:14px;border-top:1px solid var(--obs-line)">
            <div style="font-family:var(--ff-mono);font-size:.76rem;color:#2dd4db;margin-bottom:6px">Instant Reconsideration Appeal Draft:</div>
            <pre id="appeal-txt" style="color:#cbd5e1;font-size:.76rem;max-height:220px;overflow-y:auto"></pre>
          </div>
        </div>
      </div>

      <div class="cta-bar">
        <div>
          <h2 style="color:#fff;margin-bottom:4px">Automate this for every 835 your practice receives.</h2>
          <p>Push 835 remittances via EZ Quick Connect or Claude MCP, track appeals to payment, and claim up to $5,000 in matched credit through Dec 31.</p>
        </div>
        <a class="btn btn-amber" href="/signup?utm_source=tool&utm_campaign=835_decoder">Claim up to $5,000 Credit →</a>
      </div>
    </main>`,
    extraScript: `
const SAMPLE="ISA*00*          *00*          *ZZ*TSTMCR01       *ZZ*PROCLAIMTEST   *261213*0930*^*00501*000000001*0*T*:~\\nCLP*SYN-CLM-101*4*450.00*0.00*0.00*12*ICN99101~\\nCAS*CO*50*450.00~\\nCLP*SYN-CLM-102*1*200.00*150.00*0.00*12*ICN99102~\\nCAS*CO*45*50.00~\\nCLP*SYN-CLM-103*4*680.00*0.00*0.00*12*ICN99103~\\nCAS*CO*197*680.00~\\nCLP*SYN-CLM-104*4*215.00*0.00*0.00*12*ICN99104~\\nCAS*CO*97*215.00~\\nSE*10*0001~";
const ediEl=document.getElementById("edi"),rowsEl=document.getElementById("rows-835"),totEl=document.getElementById("tot-835"),ab=document.getElementById("appeal-box"),at=document.getElementById("appeal-txt");
const esc=(s)=>String(s??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function decode(){
  totEl.textContent="Decoding…";
  try{
    const r=await fetch("/api/demo/parse835",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({edi_text:ediEl.value})});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||"Parse failed");
    totEl.textContent=j.denials.length+" actionable denial(s) · $"+(j.total_denied_cents/100).toLocaleString("en-US",{minimumFractionDigits:2})+" at risk";
    rowsEl.innerHTML=j.denials.map((d,i)=>\`<div style="background:#11192b;border:1px solid #1e2a42;border-left:3px solid #2dd4db;border-radius:10px;padding:12px;margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;gap:8px;font-family:var(--ff-mono);font-size:.78rem"><strong style="color:#fff">\${esc(d.claim_id)} · CARC \${esc(d.carc)}</strong><span style="color:#fbbf24">$\${(d.denied_cents/100).toFixed(2)}</span></div>
      <div style="font-size:.85rem;color:#cbd5e1;margin:4px 0">\${esc(d.category)} — \${esc(d.recommended_action)}</div>
      <button type="button" data-idx="\${i}" style="background:#17233b;color:#2dd4db;border:1px solid #2a3c5e;border-radius:6px;padding:4px 10px;font-size:.75rem;cursor:pointer">Preview Appeal Letter</button>
    </div>\`).join("")||'<div style="color:#86efac">No actionable denials found (CARC 45 contractual write-offs are excluded).</div>';
    window._lastAppeals=j.sample_appeals||[];
    if(window._lastAppeals[0]){ab.hidden=false;at.textContent=window._lastAppeals[0];}else{ab.hidden=true;}
    rowsEl.querySelectorAll("[data-idx]").forEach(b=>{b.onclick=()=>{ab.hidden=false;at.textContent=window._lastAppeals[Number(b.dataset.idx)]||"";}});
    fetch("/api/events",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({event:"demo_835",page:location.pathname}),keepalive:true}).catch(()=>{});
  }catch(e){totEl.textContent="Error";rowsEl.innerHTML='<div style="color:#fca5a5">'+esc(e.message)+'</div>';}
}
document.getElementById("load-sample").onclick=()=>{ediEl.value=SAMPLE;decode();};
document.getElementById("run-835").onclick=decode;
ediEl.value=SAMPLE;decode();`,
  });
}

export function renderEmCalculatorPage(origin: string) {
  return layout({
    title: "Free AMA 2021 E/M Level & Modifier 25 Note Auditor — PROclaim",
    description: "Free deterministic AMA 2021 E/M (99202-99215) calculator, missed add-on detector, and Modifier 25 checker. Quotes exact chart evidence with zero data retention.",
    path: "/tools/em-calculator",
    origin,
    body: `
    <section class="hero-m"><div class="wrap">
      <span class="pill">Free Viral Tool · AMA 2021 MDM + Time · Stateless</span>
      <h1>AMA 2021 E/M &amp; Modifier 25 Note Auditor</h1>
      <p class="lead">Compare any synthetic visit note against billed CPT codes. PROclaim's deterministic Medical Context Model flags under-coding, over-coding, missed in-clinic add-ons, and missing Modifier 25 — quoting the exact chart text behind every flag.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a class="btn btn-teal" href="/#live-model">Open Full Dual Sandbox (Note + CMS-1500/UB-04) →</a>
        <a class="btn btn-amber" href="/signup?utm_source=tool&utm_campaign=em_calculator">Connect via MCP ($0 Upfront)</a>
      </div>
    </div></section>
    <main class="wrap sec">
      <div class="grid2" style="align-items:start">
        <div class="card">
          <h3>Synthetic Encounter Input (No Real PHI)</h3>
          <div style="display:grid;grid-template-columns:1fr 1fr 90px;gap:10px;margin:12px 0">
            <label style="display:grid;gap:4px;font-size:.82rem;font-weight:600">Type<select id="t" style="padding:9px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink)"><option value="established">Established</option><option value="new">New</option></select></label>
            <label style="display:grid;gap:4px;font-size:.82rem;font-weight:600">Billed CPTs<input id="b" value="99213" style="padding:9px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink)"></label>
            <label style="display:grid;gap:4px;font-size:.82rem;font-weight:600">Minutes<input id="m" type="number" value="32" style="padding:9px;border-radius:9px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink)"></label>
          </div>
          <textarea id="n" style="width:100%;min-height:170px;font-family:var(--ff-mono);font-size:.82rem;padding:12px;border-radius:10px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink)">CC: wheezing x1 day. History of asthma. Assessment: asthma exacerbation, moderate. DuoNeb nebulizer treatment given in clinic with improvement. Prednisone 40 mg daily x 5 days prescribed. Total time 32 minutes.</textarea>
          <button class="btn btn-teal" id="go" type="button" style="margin-top:12px">Audit Visit Note →</button>
        </div>
        <div class="dark-box">
          <div style="font-family:var(--ff-mono);font-size:.78rem;color:#94a3b8;border-bottom:1px solid var(--obs-line);padding-bottom:10px;margin-bottom:12px" id="em-head">PROclaim Model Output</div>
          <pre id="em-out" style="color:#cbd5e1;font-size:.8rem">Running…</pre>
        </div>
      </div>
    </main>`,
    extraScript: `
async function run(){
  const payload={patient_type:t.value,billed:b.value.split(",").map(x=>x.trim()).filter(Boolean),note:n.value};
  if(m.value!=="")payload.minutes=Number(m.value);
  const r=await fetch("/api/demo/precheck",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  const j=await r.json();
  document.getElementById("em-head").textContent="Supported E/M: "+(j.result?.supported_em||"none")+" · "+(j.result?.flags?.length||0)+" flag(s)";
  document.getElementById("em-out").textContent=JSON.stringify(j.result,null,2);
}
document.getElementById("go").onclick=run;run();`,
  });
}
