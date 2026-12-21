// Ideal Client DB (WHO / WHERE / HOW) — CMS NPPES harvesting, ICP scoring, gap analysis & sales-hook generation.
// Uses strictly public federal CMS NPPES NPI-2 organizational provider data (zero patient PHI).

export interface IcpClientRecord {
  npi: string;
  organization_name: string;
  segment: string;
  taxonomy_code: string;
  taxonomy_desc: string;
  address_line1: string;
  city: string;
  state: string;
  zip: string;
  region: string;
  phone: string;
  decision_maker_name: string;
  decision_maker_title: string;
  decision_maker_role: string;
  estimated_providers: number;
  icp_score: number;
  icp_tier: "A" | "B" | "C";
  est_annual_recoverable_cents: number;
  credit_tier_cents: number;
  website: string;
  domain: string;
  best_email: string;
  email_confidence: "verified_site" | "manual" | "missing";
  preferred_channel: "email_7touch" | "call_plus_email" | "linkedin_plus_call";
  recommended_hook: string;
  gap_status: "complete" | "needs_email" | "needs_who" | "needs_channel";
}

const REGION_MAP: Record<string, string> = {
  CT: "Northeast", ME: "Northeast", MA: "Northeast", NH: "Northeast", RI: "Northeast", VT: "Northeast",
  NJ: "Northeast", NY: "Northeast", PA: "Northeast",
  IL: "Midwest", IN: "Midwest", MI: "Midwest", OH: "Midwest", WI: "Midwest",
  IA: "Midwest", KS: "Midwest", MN: "Midwest", MO: "Midwest", NE: "Midwest", ND: "Midwest", SD: "Midwest",
  DE: "South", FL: "South", GA: "South", MD: "South", NC: "South", SC: "South", VA: "South", DC: "South", WV: "South",
  AL: "South", KY: "South", MS: "South", TN: "South", AR: "South", LA: "South", OK: "South", TX: "South",
  AZ: "West", CO: "West", ID: "West", MT: "West", NV: "West", NM: "West", UT: "West", WY: "West",
  AK: "West", CA: "West", HI: "West", OR: "West", WA: "West",
};

const HIGH_VOLUME_STATES = new Set(["TX", "FL", "CA", "NY", "IL", "PA", "OH", "GA", "NC", "MI", "NJ", "VA", "WA", "AZ", "CO", "TN", "MA"]);

export function stateToRegion(st: string) {
  return REGION_MAP[st.toUpperCase()] ?? "US";
}

export function classifyDecisionMakerRole(title: string): string {
  const t = title.toLowerCase();
  if (/ceo|chief executive|president|owner|founder|managing|partner/.test(t)) return "Owner / Executive";
  if (/cfo|finance|revenue|billing|rcm|controller/.test(t)) return "Finance / RCM Leader";
  if (/cmo|medical director|physician|md|do|doctor/.test(t)) return "Medical Director";
  if (/coo|operations|administrator|practice manager|director/.test(t)) return "Practice Administrator";
  return title ? "Authorized Official" : "Unknown (Needs WHO)";
}

export function estimateProviders(orgName: string, segment: string): number {
  const n = orgName.toLowerCase();
  if (/health system|network|partners|associates|group|medical center|clinics/.test(n)) return 6;
  if (/urgent care|express|immediate|walk-in|family care|primary care/.test(n)) return 4;
  return /urgent/i.test(segment) ? 4 : 3;
}

export function creditTierForProviders(n: number) {
  if (n >= 3) return 500000;
  if (n === 2) return 250000;
  return 100000;
}

export function computeWhoWhereHow(raw: Partial<IcpClientRecord>): IcpClientRecord {
  const state = String(raw.state ?? "").trim().toUpperCase().slice(0, 2);
  const org = String(raw.organization_name ?? "").trim();
  const segment = String(raw.segment ?? "Urgent Care").trim();
  const dmName = String(raw.decision_maker_name ?? "").trim();
  const dmTitle = String(raw.decision_maker_title ?? "").trim();
  const dmRole = classifyDecisionMakerRole(dmTitle);
  const phone = String(raw.phone ?? "").trim();
  const website = String(raw.website ?? "").trim();
  const domain = String(raw.domain ?? "").trim().toLowerCase();
  const bestEmail = String(raw.best_email ?? "").trim().toLowerCase();
  const emailConf = (bestEmail ? (raw.email_confidence && raw.email_confidence !== "missing" ? raw.email_confidence : "manual") : "missing") as IcpClientRecord["email_confidence"];
  const providers = Math.max(1, Number(raw.estimated_providers) || estimateProviders(org, segment));

  // Score 0-100 on fit + reachability
  let score = 35;
  if (/urgent care/i.test(segment) || /urgent/i.test(org)) score += 20;
  else if (/primary|family|internal|multi/i.test(segment)) score += 15;
  else score += 10;
  if (dmName) score += 15;
  if (/Owner|Finance|Medical Director|Practice Administrator/.test(dmRole)) score += 8;
  if (phone) score += 8;
  if (bestEmail) score += 10;
  else if (website) score += 4;
  if (HIGH_VOLUME_STATES.has(state)) score += 4;
  score = Math.min(100, score);

  const tier: "A" | "B" | "C" = score >= 75 ? "A" : score >= 58 ? "B" : "C";
  // Conservative annual recoverable estimate per provider ($52K/provider for urgent care, $38K for primary care)
  const perProvider = /urgent/i.test(segment) ? 52000 : 38000;
  const estRecoverableCents = providers * perProvider * 100;
  const creditCents = creditTierForProviders(providers);

  // HOW: preferred sales channel based on available verified contact info
  const preferredChannel: IcpClientRecord["preferred_channel"] =
    bestEmail ? "email_7touch" : phone && dmName ? "call_plus_email" : "linkedin_plus_call";

  // Gap status — tells the team the exact next gap to close
  const gapStatus: IcpClientRecord["gap_status"] =
    bestEmail && dmName ? "complete" : !dmName ? "needs_who" : !bestEmail ? "needs_email" : "needs_channel";

  const hook = /urgent/i.test(segment)
    ? `Urgent care angle (${state}): Catch 99213→99214 under-coding + unbilled nebulizers/rapid tests/splints/Modifier 25 before submission; $0 upfront + $${(creditCents / 100).toLocaleString()} year-end credit.`
    : `${segment} angle (${state}): Bidirectional AMA 2021 E/M audit + CMS-1500 scrubber + automated X12 835 CARC appeals; $0 upfront + $${(creditCents / 100).toLocaleString()} matching credit.`;

  return {
    npi: String(raw.npi ?? "").trim(),
    organization_name: org,
    segment,
    taxonomy_code: String(raw.taxonomy_code ?? "").trim(),
    taxonomy_desc: String(raw.taxonomy_desc ?? "").trim(),
    address_line1: String(raw.address_line1 ?? "").trim(),
    city: String(raw.city ?? "").trim(),
    state,
    zip: String(raw.zip ?? "").trim().slice(0, 5),
    region: stateToRegion(state),
    phone,
    decision_maker_name: dmName,
    decision_maker_title: dmTitle,
    decision_maker_role: dmRole,
    estimated_providers: providers,
    icp_score: score,
    icp_tier: tier,
    est_annual_recoverable_cents: estRecoverableCents,
    credit_tier_cents: creditCents,
    website,
    domain,
    best_email: bestEmail,
    email_confidence: emailConf,
    preferred_channel: preferredChannel,
    recommended_hook: hook,
    gap_status: gapStatus,
  };
}

export async function harvestNppesState(state: string, segment: string, limit = 15): Promise<IcpClientRecord[]> {
  const st = state.toUpperCase().slice(0, 2);
  const url = `https://npiregistry.cms.hhs.gov/api/?version=2.1&enumeration_type=NPI-2&address_purpose=LOCATION&state=${encodeURIComponent(st)}&taxonomy_description=${encodeURIComponent(segment)}&limit=${Math.min(50, Math.max(1, limit))}`;
  const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "PROclaim-ICP/1.0" } }).catch(() => null);
  if (!r || !r.ok) return [];
  const j = await r.json<any>().catch(() => ({}));
  const out: IcpClientRecord[] = [];
  for (const x of j.results ?? []) {
    const npi = String(x.number ?? "").trim();
    const orgName = String(x.basic?.organization_name ?? "").trim();
    if (!/^\d{10}$/.test(npi) || !orgName) continue;
    const addr = (x.addresses ?? []).find((a: any) => a.address_purpose === "LOCATION") ?? x.addresses?.[0] ?? {};
    const tax = (x.taxonomies ?? []).find((t: any) => t.primary) ?? x.taxonomies?.[0] ?? {};
    const first = String(x.basic?.authorized_official_first_name ?? "").trim();
    const last = String(x.basic?.authorized_official_last_name ?? "").trim();
    const dmName = [first, last].filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
    const dmTitle = String(x.basic?.authorized_official_title_or_position ?? "").trim();
    const phone = String(addr.telephone_number ?? x.basic?.authorized_official_telephone_number ?? "").trim();
    out.push(computeWhoWhereHow({
      npi,
      organization_name: orgName,
      segment,
      taxonomy_code: String(tax.code ?? ""),
      taxonomy_desc: String(tax.desc ?? segment),
      address_line1: String(addr.address_1 ?? ""),
      city: String(addr.city ?? ""),
      state: String(addr.state ?? st),
      zip: String(addr.postal_code ?? "").slice(0, 5),
      phone,
      decision_maker_name: dmName,
      decision_maker_title: dmTitle,
    }));
  }
  return out;
}

export async function upsertIcpClients(db: D1Database, records: IcpClientRecord[]) {
  if (!records.length) return 0;
  const stmts = records.map((c) =>
    db.prepare(
      `INSERT INTO icp_clients (
        npi,organization_name,segment,taxonomy_code,taxonomy_desc,address_line1,city,state,zip,region,phone,
        decision_maker_name,decision_maker_title,decision_maker_role,estimated_providers,icp_score,icp_tier,
        est_annual_recoverable_cents,credit_tier_cents,website,domain,best_email,email_confidence,
        preferred_channel,recommended_hook,gap_status,last_enriched_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
      ON CONFLICT(npi) DO UPDATE SET
        organization_name=excluded.organization_name,
        phone=CASE WHEN excluded.phone!='' THEN excluded.phone ELSE icp_clients.phone END,
        decision_maker_name=CASE WHEN excluded.decision_maker_name!='' THEN excluded.decision_maker_name ELSE icp_clients.decision_maker_name END,
        decision_maker_title=CASE WHEN excluded.decision_maker_title!='' THEN excluded.decision_maker_title ELSE icp_clients.decision_maker_title END,
        decision_maker_role=excluded.decision_maker_role,
        website=CASE WHEN excluded.website!='' THEN excluded.website ELSE icp_clients.website END,
        domain=CASE WHEN excluded.domain!='' THEN excluded.domain ELSE icp_clients.domain END,
        best_email=CASE WHEN excluded.best_email!='' THEN excluded.best_email ELSE icp_clients.best_email END,
        email_confidence=CASE WHEN excluded.best_email!='' THEN excluded.email_confidence ELSE icp_clients.email_confidence END,
        icp_score=excluded.icp_score,
        icp_tier=excluded.icp_tier,
        preferred_channel=CASE WHEN COALESCE(NULLIF(excluded.best_email,''), icp_clients.best_email)!='' THEN 'email_7touch' ELSE excluded.preferred_channel END,
        gap_status=CASE WHEN COALESCE(NULLIF(excluded.best_email,''), icp_clients.best_email)!='' AND COALESCE(NULLIF(excluded.decision_maker_name,''), icp_clients.decision_maker_name)!='' THEN 'complete' ELSE excluded.gap_status END,
        recommended_hook=excluded.recommended_hook,
        last_enriched_at=datetime('now'),
        updated_at=datetime('now')`
    ).bind(
      c.npi, c.organization_name, c.segment, c.taxonomy_code, c.taxonomy_desc, c.address_line1, c.city, c.state, c.zip, c.region, c.phone,
      c.decision_maker_name, c.decision_maker_title, c.decision_maker_role, c.estimated_providers, c.icp_score, c.icp_tier,
      c.est_annual_recoverable_cents, c.credit_tier_cents, c.website, c.domain, c.best_email, c.email_confidence,
      c.preferred_channel, c.recommended_hook, c.gap_status
    )
  );
  // Batch in chunks of 40 for D1 limits
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }
  return records.length;
}
