export interface Env {
  DB: D1Database;
  FILES?: R2Bucket;
  ASSETS: Fetcher;
  ENCRYPTION_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_ONBOARDING?: string;
  STRIPE_PRICE_ENTERPRISE?: string;
  LEAD_WEBHOOK_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  OUTBOUND_FROM?: string;
}

export const BONUS_DEADLINE = "2026-12-31";
export const FORM_VERSION = "2026-11-v1";

const enc = new TextEncoder();
const dec = new TextDecoder();

export const hex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string) =>
  new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
export const randomHex = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const uid = () => crypto.randomUUID();
export async function sha256Hex(s: string) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

// Workers cap PBKDF2 at 100,000 iterations.
export async function hashPassword(pw: string, saltHex?: string) {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return { hash: hex(bits), salt: hex(salt) };
}
export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function aesKey(env: Env) {
  if (!env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY secret is not configured");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(env.ENCRYPTION_KEY));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function encryptJson(env: Env, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(JSON.stringify(value)));
  return hex(iv) + ":" + hex(ct);
}
export async function decryptJson(env: Env, blob: string) {
  const [iv, ct] = blob.split(":");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(iv) }, await aesKey(env), fromHex(ct));
  return JSON.parse(dec.decode(pt));
}

/** Sign-up bonus: 1 doctor $1,000 · 2 doctors $2,500 · 3+ doctors $5,000 (in cents). */
export function bonusForDoctors(n: number) {
  if (n >= 3) return 500000;
  if (n === 2) return 250000;
  return 100000;
}

export const CLAIM_STATUSES = ["new", "in_review", "appealed", "resubmitted", "paid", "written_off"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const HIPAA_FORM_TEXT = `HIPAA AUTHORIZATION & BUSINESS ASSOCIATE AGREEMENT (BAA) ACKNOWLEDGMENT

TEMPLATE — must be reviewed by your healthcare attorney before production use.

1. Parties. The medical practice identified below (the "Covered Entity") engages PROclaim (the "Business Associate") to verify, scrub, and manage medical claims and denials on its behalf.

2. Purpose and permitted uses. The Covered Entity authorizes the Business Associate to create, receive, maintain and transmit protected health information (PHI) solely to review denied claims, prepare and submit appeals and corrected claims, communicate with payers about payment, and track claim status. These are payment and health care operations activities under 45 CFR 164.506. PHI will not be sold, used for marketing, or used to train models for other customers.

3. Minimum necessary. The Business Associate will request, access and disclose only the minimum PHI needed for the purposes above.

4. Safeguards. The Business Associate will use administrative, physical and technical safeguards consistent with the HIPAA Security Rule (45 CFR Part 164, Subpart C), including encryption in transit and at rest, access controls and audit logging.

5. Subcontractors. Any subcontractor that handles PHI must agree in writing to the same restrictions and safeguards.

6. Breach and incident reporting. The Business Associate will report any use or disclosure of PHI not permitted by this agreement, and any security incident or breach of unsecured PHI, to the Covered Entity without unreasonable delay and as required by 45 CFR 164.410.

7. Individual rights. The Business Associate will help the Covered Entity respond to patient requests for access, amendment and an accounting of disclosures.

8. Records and audit. The Business Associate will make its internal practices, books and records relating to PHI available to the Secretary of HHS as required.

9. Term and return of PHI. This agreement lasts while services are provided. When the account is deleted or services end, the Business Associate will return or destroy all PHI where feasible; where not feasible, protections continue for as long as PHI is retained.

10. Release. The Covered Entity releases the Business Associate to contact payers, clearinghouses and billing vendors on its behalf, and to receive claim and remittance data from the practice management, EHR/EMR and billing systems it connects.

By signing, the signer confirms they are authorized to bind the Covered Entity to this agreement.`;

// Pre-authorization denials: CARC 15 (auth missing/invalid), 197 (absent), 198 (exceeded).
export const PREAUTH_CARCS = ["15", "197", "198"];
export const PREAUTH_RATE = 0.03;      // 3% of denied pre-auth claims
export const OTHER_RATE = 1 / 3;       // 1/3 of all other denied claims

export function base64Url(bytes: Uint8Array | ArrayBuffer) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (const b of arr) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export async function pkceChallenge(verifier: string) {
  return base64Url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
}
export async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

export async function verifyStripeSignature(payload: string, sigHeader: string, secret: string): Promise<boolean> {
  const parts = Object.fromEntries(sigHeader.split(",").map((kv) => kv.split("=").map((x) => x.trim())));
  const t = parts.t, v1 = parts.v1;
  if (!t || !v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`));
  return safeEqual(hex(mac), v1);
}

export function validateClaimInput(cl: any): string | null {
  if (!cl || typeof cl !== "object") return "claim must be an object";
  if (typeof cl.claim_id !== "string" || !cl.claim_id.trim()) return "claim_id is required";
  if (!["CMS-1500", "UB-04"].includes(cl.form)) return "form must be CMS-1500 or UB-04";
  if (!cl.claim_info || typeof cl.claim_info !== "object" || !Array.isArray(cl.claim_info.diagnoses)) return "claim_info.diagnoses array is required";
  if (!cl.payer || typeof cl.payer !== "object") return "payer object is required";
  if (!cl.subscriber || typeof cl.subscriber !== "object") return "subscriber object is required";
  if (!cl.patient || typeof cl.patient !== "object") return "patient object is required";
  if (!cl.billing_provider || typeof cl.billing_provider !== "object") return "billing_provider object is required";
  if (!Array.isArray(cl.lines) || !cl.lines.length) return "lines array must contain at least 1 service line";
  if (cl.lines.length > 50) return "max 50 service lines per claim";
  for (const l of cl.lines) {
    if (!l || typeof l !== "object" || typeof l.dos_from !== "string" || typeof l.cpt !== "string") return "each line requires dos_from and cpt strings";
    if (!Array.isArray(l.modifiers)) l.modifiers = [];
  }
  return null;
}

/** Fees and the dollar-for-dollar billing-credit match (credit = fees, capped at the sign-up bonus). */
export function feesAndCredit(preauthCents: number, otherCents: number, bonusCap: number) {
  const fee = Math.round(preauthCents * PREAUTH_RATE + otherCents * OTHER_RATE);
  const credit = Math.min(fee, bonusCap);
  return { fee_cents: fee, credit_applied_cents: credit, credit_remaining_cents: bonusCap - credit, amount_due_cents: fee - credit };
}
