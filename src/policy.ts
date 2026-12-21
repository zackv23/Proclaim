// Payer medical policy store, evidence-to-policy gap analysis, cited appeal packet,
// and continuous learning loop (appeal outcomes -> shadow rules).
import { carcInfo } from "./eras.ts";

export interface PolicyCriterion {
  id: string;
  label: string;
  required: boolean;
  /** Case-insensitive regex source used to locate supporting evidence in clinical notes. */
  pattern: string;
  /** Short hint telling the biller/clinician where to look if missing. */
  hint?: string;
}

export interface PayerPolicy {
  id?: string;
  payer: string;
  policy_id: string;
  title: string;
  cpt_codes: string[];
  carc_codes: string[];
  effective_date?: string | null;
  source_url?: string | null;
  criteria: PolicyCriterion[];
}

export interface CriterionResult {
  id: string;
  label: string;
  required: boolean;
  status: "MET" | "MISSING";
  evidence_quote: string | null;
  hint?: string;
}

export interface GapAnalysisResult {
  claim_id: string;
  payer: string;
  cpt_code: string;
  carc: string;
  carc_category: string;
  matched_policies: Array<{ policy_id: string; title: string; payer: string; source_url?: string | null }>;
  criteria_checklist: CriterionResult[];
  met_count: number;
  required_count: number;
  readiness_score: number;
  appeal_recommended: boolean;
  missing_items: string[];
  cited_appeal_letter: string;
}

export interface AppealOutcomeInput {
  claim_id: string;
  payer: string;
  cpt_code: string;
  icd10_codes?: string[];
  modifiers?: string[];
  carc: string;
  outcome: "overturned" | "upheld" | "partial";
  policy_id?: string | null;
  winning_evidence?: string | null;
  recovered_cents?: number;
}

export interface ShadowRule {
  id: string;
  payer: string;
  cpt_code: string;
  carc: string;
  required_modifier: string | null;
  required_evidence: string | null;
  denial_count: number;
  overturn_count: number;
  confidence: number;
  active: number;
  updated_at?: string;
}

/** Public baseline payer policies (CMS NCD/LCD & public payer CPBs). Always available offline & as D1 seed. */
export const BASELINE_POLICIES: PayerPolicy[] = [
  {
    payer: "MEDICARE",
    policy_id: "CMS-NCD-220.2",
    title: "Magnetic Resonance Imaging (MRI) — Lumbar Spine & Musculoskeletal",
    cpt_codes: ["72148", "72149", "72158", "73721", "73221"],
    carc_codes: ["50", "16", "197"],
    effective_date: "2024-01-01",
    source_url: "https://www.cms.gov/medicare-coverage-database/view/ncd.aspx?ncdid=177",
    criteria: [
      {
        id: "conservative_therapy",
        label: "Failed conservative therapy (>= 4-6 weeks PT, NSAIDs, or home exercise)",
        required: true,
        pattern: "(physical therapy|\\bPT\\b|conservative (therapy|treatment|care|management)|NSAID|ibuprofen|naproxen|home exercise).{0,80}(fail|persist|no relief|weeks|wks|months)|\\b[4-9]\\s*(weeks|wks)\\b.{0,40}(PT|physical therapy|conservative)",
        hint: "Check physical therapy progress notes or primary care medication history for >= 4-6 weeks of conservative care.",
      },
      {
        id: "neuro_or_red_flag",
        label: "Objective physical exam finding (radiculopathy, motor/sensory deficit, or red-flag symptom)",
        required: true,
        pattern: "(radiculopathy|straight leg raise|SLR|weakness|numbness|paresthesia|reflex|neurologic|cauda equina|foot drop|sciatica|limited ROM|range of motion)",
        hint: "Pull the musculoskeletal or neurological physical exam section from the ordering provider's note.",
      },
      {
        id: "clinical_indication",
        label: "Specific anatomic symptom duration & diagnostic indication",
        required: true,
        pattern: "(low back pain|lumbar|cervical|knee pain|shoulder pain|herniat|stenosis|tear|pain).{0,60}(weeks|months|chronic|worsening|severe|radiating)",
        hint: "Include HPI documenting symptom onset, duration, and severity.",
      },
    ],
  },
  {
    payer: "UHC",
    policy_id: "UHC-CPB-INFUSION-01",
    title: "Medical Necessity — Specialty Infusion & Biologic Therapy",
    cpt_codes: ["96365", "96413", "J1745", "J0129", "J3380", "J2350"],
    carc_codes: ["50", "197", "16"],
    effective_date: "2025-01-01",
    source_url: "https://www.uhcprovider.com/en/policies-protocols/commercial-policies.html",
    criteria: [
      {
        id: "confirmed_diagnosis",
        label: "Confirmed diagnosis supported by lab, pathology, or specialist assessment",
        required: true,
        pattern: "(diagnos|confirmed|biopsy|seropositive|rheumatoid|crohn|ulcerative colitis|multiple sclerosis|malignan|carcinoma|autoimmune|endoscopy)",
        hint: "Attach pathology report, lab panel, or specialist consult note.",
      },
      {
        id: "step_therapy",
        label: "Prior step-therapy failure or contraindication to first-line agent",
        required: true,
        pattern: "(failed|intoleran|contraindicat|inadequate response|step therapy|methotrexate|steroid|prednisone|DMARD|first-line)",
        hint: "Document prior first-line medications tried, dates, and reason for discontinuation.",
      },
      {
        id: "infusion_time_or_dose",
        label: "Documented start/stop time, dosage, and clinical supervision",
        required: true,
        pattern: "(start(ed)?\\s*time|stop\\s*time|infused over|\\d+\\s*(mg|mcg|mL|min|minutes)|infusion|administered)",
        hint: "Attach the Medication Administration Record (MAR) or nursing infusion flowsheet.",
      },
    ],
  },
  {
    payer: "AETNA",
    policy_id: "AETNA-CPB-0004",
    title: "Durable Medical Equipment (DME) & CPAP Medical Necessity",
    cpt_codes: ["E0601", "E0470", "E0747", "L1832", "K0004"],
    carc_codes: ["50", "16", "197"],
    effective_date: "2025-01-01",
    source_url: "https://www.aetna.com/health-care-professionals/clinical-policy-bulletins.html",
    criteria: [
      {
        id: "diagnostic_study",
        label: "Objective diagnostic study / sleep study (AHI >= 15, or AHI >= 5 with symptoms)",
        required: true,
        pattern: "(AHI|apnea[- ]hypopnea|polysomnography|sleep study|oxygen saturation|SpO2|x-ray|radiograph|fracture)",
        hint: "Attach the signed sleep study report or imaging study.",
      },
      {
        id: "face_to_face",
        label: "Face-to-face clinical evaluation & physician order/attestation",
        required: true,
        pattern: "(face[- ]to[- ]face|evaluated|ordered|prescribed|attest|medically necessary|physician order)",
        hint: "Attach the signed face-to-face evaluation note and Standard Written Order (SWO).",
      },
    ],
  },
  {
    payer: "ALL",
    policy_id: "PROCLAIM-MOD25-EM",
    title: "Distinct E/M Service with Same-Day Procedure (Modifier 25 / CARC 97 & 236)",
    cpt_codes: ["99202", "99203", "99204", "99205", "99212", "99213", "99214", "99215"],
    carc_codes: ["97", "236", "4", "16"],
    effective_date: "2025-01-01",
    source_url: "https://www.cms.gov/medicare/coding-billing/national-correct-coding-initiative-ncci-edits",
    criteria: [
      {
        id: "separate_identifiable_em",
        label: "Significant, separately identifiable E/M service above and beyond the procedure",
        required: true,
        pattern: "(separate(ly)?\\s+identifiable|distinct|above and beyond|unrelated|additional (complaint|problem|diagnosis)|separate (history|exam|assessment))",
        hint: "Highlight the separate HPI, exam, and medical decision-making distinct from the procedure.",
      },
      {
        id: "modifier_25_present",
        label: "Modifier 25 / distinct procedural service documentation",
        required: false,
        pattern: "(modifier\\s*25|\\b25\\b|procedure note|consent obtained)",
        hint: "Ensure Modifier 25 is appended to the E/M line on the corrected 837P claim.",
      },
    ],
  },
];

const norm = (s: string | undefined | null) => (s ?? "").trim().toUpperCase();

function rowToPolicy(r: any): PayerPolicy {
  return {
    id: r.id,
    payer: r.payer,
    policy_id: r.policy_id,
    title: r.title,
    cpt_codes: safeJsonArray(r.cpt_codes),
    carc_codes: safeJsonArray(r.carc_codes),
    effective_date: r.effective_date ?? null,
    source_url: r.source_url ?? null,
    criteria: safeJsonArray(r.criteria_json),
  };
}

function safeJsonArray(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string") return [];
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function upsertPolicy(db: D1Database, p: PayerPolicy): Promise<string> {
  const id = p.id || `pol_${norm(p.payer)}_${norm(p.policy_id)}`.replace(/[^A-Z0-9_-]/g, "_");
  await db
    .prepare(
      `INSERT INTO payer_policies (id, payer, policy_id, title, cpt_codes, carc_codes, effective_date, source_url, criteria_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(payer, policy_id) DO UPDATE SET
         title=excluded.title,
         cpt_codes=excluded.cpt_codes,
         carc_codes=excluded.carc_codes,
         effective_date=excluded.effective_date,
         source_url=excluded.source_url,
         criteria_json=excluded.criteria_json,
         updated_at=datetime('now')`
    )
    .bind(
      id,
      norm(p.payer),
      p.policy_id.trim(),
      p.title.trim(),
      JSON.stringify(p.cpt_codes.map(norm)),
      JSON.stringify(p.carc_codes.map(norm)),
      p.effective_date ?? null,
      p.source_url ?? null,
      JSON.stringify(p.criteria)
    )
    .run();
  return id;
}

export async function lookupPolicies(
  db: D1Database | null,
  query: { payer?: string; cpt_code?: string; carc?: string }
): Promise<PayerPolicy[]> {
  const payerQ = norm(query.payer);
  const cptQ = norm(query.cpt_code);
  const carcQ = norm(query.carc);

  const dbPolicies: PayerPolicy[] = [];
  if (db) {
    try {
      const res = await db.prepare("SELECT * FROM payer_policies ORDER BY updated_at DESC LIMIT 200").all();
      for (const r of res.results ?? []) dbPolicies.push(rowToPolicy(r));
    } catch {
      // Table may not exist yet in an unmigrated local env; fall back to baseline.
    }
  }

  // Merge D1 policies with built-in baseline (D1 overrides same payer+policy_id).
  const seen = new Set(dbPolicies.map((p) => `${norm(p.payer)}::${norm(p.policy_id)}`));
  const all = [...dbPolicies, ...BASELINE_POLICIES.filter((p) => !seen.has(`${norm(p.payer)}::${norm(p.policy_id)}`))];

  const scored = all
    .map((p) => {
      let score = 0;
      const pPayer = norm(p.payer);
      if (payerQ) {
        if (pPayer === payerQ || pPayer.includes(payerQ) || payerQ.includes(pPayer)) score += 4;
        else if (pPayer === "ALL" || pPayer === "MEDICARE") score += 1;
        else return { p, score: -1 };
      }
      if (cptQ) {
        if (p.cpt_codes.map(norm).includes(cptQ)) score += 6;
        else if (p.cpt_codes.length > 0) return { p, score: -1 };
      }
      if (carcQ) {
        if (p.carc_codes.map(norm).includes(carcQ)) score += 2;
      }
      return { p, score };
    })
    .filter((x) => x.score > 0 || (!payerQ && !cptQ && !carcQ))
    .sort((a, b) => b.score - a.score);

  return scored.map((x) => x.p);
}

function findQuote(note: string, pattern: string): string | null {
  let rx: RegExp;
  try {
    rx = new RegExp(pattern, "i");
  } catch {
    return null;
  }
  const segments = note
    .split(/(?<=[.!?\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segments) {
    if (rx.test(seg)) return seg.length > 260 ? seg.slice(0, 257) + "..." : seg;
  }
  const m = rx.exec(note);
  if (!m) return null;
  const start = Math.max(0, m.index - 40);
  const end = Math.min(note.length, m.index + m[0].length + 80);
  return note.slice(start, end).trim();
}

export function analyzeEvidenceGap(
  input: {
    claim_id: string;
    payer: string;
    cpt_code: string;
    carc: string;
    denied_cents?: number;
    payer_icn?: string | null;
    note: string;
    practice_name?: string;
  },
  policies: PayerPolicy[]
): GapAnalysisResult {
  const info = carcInfo(input.carc);
  const activePolicies = policies.slice(0, 3);
  const checklist: CriterionResult[] = [];
  const seenCriteria = new Set<string>();

  for (const pol of activePolicies) {
    for (const c of pol.criteria) {
      if (seenCriteria.has(c.id)) continue;
      seenCriteria.add(c.id);
      const quote = findQuote(input.note, c.pattern);
      checklist.push({
        id: c.id,
        label: c.label,
        required: c.required,
        status: quote ? "MET" : "MISSING",
        evidence_quote: quote,
        hint: c.hint,
      });
    }
  }

  const requiredItems = checklist.filter((c) => c.required);
  const metRequired = requiredItems.filter((c) => c.status === "MET").length;
  const requiredCount = requiredItems.length;
  const readinessScore = requiredCount > 0 ? Math.round((metRequired / requiredCount) * 100) : 50;
  const missingItems = checklist
    .filter((c) => c.status === "MISSING")
    .map((c) => `${c.label}${c.hint ? ` — ${c.hint}` : ""}`);

  const practice = input.practice_name || "Provider Practice";
  const amountStr = input.denied_cents ? `$${(input.denied_cents / 100).toFixed(2)}` : "(see attached claim)";
  const policyRefs = activePolicies.length
    ? activePolicies.map((p) => `- ${p.policy_id}: ${p.title}${p.source_url ? ` (${p.source_url})` : ""}`).join("\n")
    : `- Standard CARC ${input.carc} (${info.category}) clinical reconsideration guidelines`;

  const evidenceLines = checklist
    .filter((c) => c.status === "MET")
    .map((c) => `- [MET] ${c.label}\n  Chart Evidence: "${c.evidence_quote}"`)
    .join("\n");

  const missingSection = missingItems.length
    ? `\nACTION REQUIRED BEFORE SUBMISSION (Missing Criteria):\n${missingItems.map((m) => `- ${m}`).join("\n")}\n`
    : "";

  const citedAppealLetter = `FORMAL CLINICAL RECONSIDERATION & APPEAL PACKET

From: ${practice}
To: ${input.payer} — Appeals / Medical Review Department
Claim ID: ${input.claim_id}    Payer ICN: ${input.payer_icn || "(on file)"}
Procedure (CPT/HCPCS): ${input.cpt_code}    Denial Code: CARC ${input.carc} (${info.category})
Amount Denied: ${amountStr}

Applicable Coverage Policy References:
${policyRefs}

Clinical Evidence Mapping (Extracted Verbatim from Patient Record):
${evidenceLines || "- [No direct policy criteria matched in the supplied note excerpt; attach full clinical documentation.]"}
${missingSection}
Request for Reprocessing:
Based on the documented clinical findings above, the billed service (${input.cpt_code}) satisfies medical necessity and coverage criteria under the referenced policy. Recommended handling: ${info.action}

Please overturn this denial and remit payment in full, or provide the specific clinical rationale and reviewer credentials supporting any upheld determination.

Sincerely,
${practice}

(DRAFT — qualified biller or clinician sign-off required before submission.)`;

  return {
    claim_id: input.claim_id,
    payer: input.payer,
    cpt_code: input.cpt_code,
    carc: input.carc,
    carc_category: info.category,
    matched_policies: activePolicies.map((p) => ({
      policy_id: p.policy_id,
      title: p.title,
      payer: p.payer,
      source_url: p.source_url ?? null,
    })),
    criteria_checklist: checklist,
    met_count: metRequired,
    required_count: requiredCount,
    readiness_score: readinessScore,
    appeal_recommended: readinessScore >= 50 || missingItems.length === 0,
    missing_items: missingItems,
    cited_appeal_letter: citedAppealLetter,
  };
}

export async function recordAppealOutcome(
  db: D1Database,
  practiceId: string,
  input: AppealOutcomeInput
): Promise<{ outcome_id: string; shadow_rule: ShadowRule }> {
  const id = `out_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const payer = norm(input.payer);
  const cpt = norm(input.cpt_code);
  const carc = norm(input.carc);

  await db
    .prepare(
      `INSERT INTO appeal_outcomes
       (id, practice_id, claim_id, payer, cpt_code, icd10_codes, modifiers, carc, outcome, policy_id, winning_evidence, recovered_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      practiceId,
      input.claim_id.trim(),
      payer,
      cpt,
      JSON.stringify((input.icd10_codes ?? []).map(norm)),
      JSON.stringify((input.modifiers ?? []).map(norm)),
      carc,
      input.outcome,
      input.policy_id ?? null,
      input.winning_evidence ?? null,
      Math.max(0, Math.round(input.recovered_cents ?? 0))
    )
    .run();

  const shadow_rule = await rebuildShadowRule(db, payer, cpt, carc);
  return { outcome_id: id, shadow_rule };
}

export async function rebuildShadowRule(
  db: D1Database,
  payer: string,
  cptCode: string,
  carc: string
): Promise<ShadowRule> {
  const p = norm(payer);
  const c = norm(cptCode);
  const k = norm(carc);

  const rows = await db
    .prepare(
      `SELECT outcome, modifiers, winning_evidence
       FROM appeal_outcomes
       WHERE payer=? AND cpt_code=? AND carc=?
       ORDER BY created_at DESC LIMIT 100`
    )
    .bind(p, c, k)
    .all<{ outcome: string; modifiers: string; winning_evidence: string | null }>();

  const list = rows.results ?? [];
  const denialCount = list.length;
  const overturnCount = list.filter((r) => r.outcome === "overturned" || r.outcome === "partial").length;
  const confidence = denialCount > 0 ? Math.round((overturnCount / denialCount) * 100) / 100 : 0;

  // Find most common winning modifier & latest winning evidence on overturned appeals.
  const modCounts = new Map<string, number>();
  let latestEvidence: string | null = null;
  for (const r of list) {
    if (r.outcome === "overturned" || r.outcome === "partial") {
      if (!latestEvidence && r.winning_evidence) latestEvidence = r.winning_evidence;
      for (const m of safeJsonArray(r.modifiers)) {
        const mod = norm(String(m));
        if (mod) modCounts.set(mod, (modCounts.get(mod) ?? 0) + 1);
      }
    }
  }
  let topMod: string | null = null;
  let topModCount = 0;
  for (const [m, cnt] of modCounts) {
    if (cnt > topModCount) {
      topMod = m;
      topModCount = cnt;
    }
  }

  const ruleId = `sr_${p}_${c}_${k}`.replace(/[^A-Z0-9_-]/g, "_");
  await db
    .prepare(
      `INSERT INTO shadow_rules (id, payer, cpt_code, carc, required_modifier, required_evidence, denial_count, overturn_count, confidence, active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))
       ON CONFLICT(payer, cpt_code, carc) DO UPDATE SET
         required_modifier=COALESCE(excluded.required_modifier, shadow_rules.required_modifier),
         required_evidence=COALESCE(excluded.required_evidence, shadow_rules.required_evidence),
         denial_count=excluded.denial_count,
         overturn_count=excluded.overturn_count,
         confidence=excluded.confidence,
         active=1,
         updated_at=datetime('now')`
    )
    .bind(ruleId, p, c, k, topMod, latestEvidence, denialCount, overturnCount, confidence)
    .run();

  return {
    id: ruleId,
    payer: p,
    cpt_code: c,
    carc: k,
    required_modifier: topMod,
    required_evidence: latestEvidence,
    denial_count: denialCount,
    overturn_count: overturnCount,
    confidence,
    active: 1,
  };
}

export async function listShadowRules(db: D1Database, payer?: string): Promise<ShadowRule[]> {
  try {
    const q = payer
      ? db.prepare("SELECT * FROM shadow_rules WHERE active=1 AND payer=? ORDER BY denial_count DESC, confidence DESC LIMIT 100").bind(norm(payer))
      : db.prepare("SELECT * FROM shadow_rules WHERE active=1 ORDER BY denial_count DESC, confidence DESC LIMIT 100");
    const res = await q.all<ShadowRule>();
    return res.results ?? [];
  } catch {
    return [];
  }
}

export async function getShadowWarnings(
  db: D1Database | null,
  payer: string | undefined | null,
  cptCodes: string[]
): Promise<Array<{ code: string; severity: "warn"; message: string; rule: ShadowRule }>> {
  if (!db || !payer || !cptCodes.length) return [];
  const rules = await listShadowRules(db, payer);
  const cptSet = new Set(cptCodes.map(norm));
  return rules
    .filter((r) => cptSet.has(norm(r.cpt_code)))
    .map((r) => ({
      code: `SHADOW_${r.payer}_${r.cpt_code}_CARC_${r.carc}`,
      severity: "warn" as const,
      message: `${r.payer} historically denies CPT ${r.cpt_code} with CARC ${r.carc} (${r.denial_count} logged, ${Math.round(r.confidence * 100)}% overturned).${r.required_modifier ? ` Winning modifier: ${r.required_modifier}.` : ""}${r.required_evidence ? ` Winning evidence: ${r.required_evidence}.` : ""}`,
      rule: r,
    }));
}
