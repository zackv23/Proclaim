// Nationwide 7-Touch Outbound Email Campaign Engine (built for the 5-7 touches -> 1 yes curve).
// CAN-SPAM compliant: physical address, 1-click unsubscribe link, List-Unsubscribe header, global suppression.

export interface SequenceTouch {
  step: number;
  dayOffset: number;       // cumulative days from enrollment
  waitDaysAfter: number;   // days to wait before the next touch
  angle: string;
  subject: string;
  text: string;
}

export const US_STATES = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME",
  "MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI",
  "SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY",
] as const;

export const SEVEN_TOUCH_SEQUENCE: SequenceTouch[] = [
  {
    step: 1, dayOffset: 0, waitDaysAfter: 3,
    angle: "The Two-Leakage Hook (835s only show half the loss)",
    subject: "{{practice_name}} — what your 835 remittances never show you",
    text: `Hi {{first_name}},

Most {{specialty}} practices in {{state}} track payer denials — typically 8–12% of claims.

What never appears on an 835 remittance is front-end leakage: visits billed at 99213 when documented MDM or time supports 99214, plus in-clinic nebulizers, rapid tests, splints, and IM drugs documented in the note but never billed on the CMS-1500.

We built PROclaim (Medical Context Protocol & Model) — not another billing dashboard, but AI-native infrastructure that catches both before submission and automates X12 835 appeals after.

• $0 upfront (3% on denied pre-auths + 1/3 on other denials)
• Up to {{credit_tier}} in dollar-for-dollar year-end matching credit through Dec 31, 2026
• Calculate {{practice_name}}'s annual recoverable revenue (30 sec, no login): {{roi_url}}

Open to a 2-minute look?

— {{sender_name}}`,
  },
  {
    step: 2, dayOffset: 3, waitDaysAfter: 4,
    angle: "Zero-Login Proof (Free X12 835 Decoder & E/M Auditor)",
    subject: "Re: {{practice_name}} — test it live in 10 seconds (no login)",
    text: `Hi {{first_name}},

No pitch deck needed — you can test our live Medical Context Model right now with zero signup and zero data stored:

1. Free X12 835 ERA Decoder & Appeal Previewer (paste synthetic 835 EDI):
{{decoder_url}}

2. Free AMA 2021 E/M & Modifier 25 Note Auditor (quotes exact chart text):
{{em_url}}

In our 2,000-claim synthetic benchmark (CMS-1500 & UB-04), clearinghouse syntax checks caught only 178 of 721 seeded errors. PROclaim caught 100% with zero false positives.

Worth trying one sample encounter?

— {{sender_name}}`,
  },
  {
    step: 3, dayOffset: 7, waitDaysAfter: 5,
    angle: "Audit Safety & Bidirectional Accuracy",
    subject: "The #1 objection clinicians ask about AI coding",
    text: `Hi {{first_name}},

Whenever I show PROclaim to {{specialty}} owners in {{state}}, the first question is always:
"Will AI aggressively upcode us and trigger a payer audit?"

No — and that's why we built a deterministic Medical Context Model instead of a black-box LLM:
• Bidirectional accuracy: flags over-coded visits (e.g., viral URI billed as 99214) just as strictly as under-coded ones.
• Exact chart evidence: every single flag quotes the exact sentence from the visit note or CMS-1500/UB-04 field.
• Human-in-command: PROclaim never alters or submits a claim without certified coder or clinician confirmation.

See the 10-tool protocol spec here: {{protocol_url}}

— {{sender_name}}`,
  },
  {
    step: 4, dayOffset: 12, waitDaysAfter: 6,
    angle: "Category Manifesto (Protocol vs. Legacy Billing Features)",
    subject: "We're not a feature. We're a category.",
    text: `Hi {{first_name}},

Payers already deploy automated engines that deny claims in milliseconds. Fighting back with human click-queues 45 days later is a losing game.

PROclaim is the Medical Context Protocol & Model — infrastructure that Claude, your EHR copilot, or your RCM team talks to directly over Streamable HTTP MCP:
• precheck_visit — AMA 2021 E/M, missed add-ons, Modifier 25
• scrub_claim — 29 CMS-1500/837P & UB-04/837I checks + NCCI/MUE loaders
• parse_835 & draft_appeal — instant CARC triage & reconsideration letters

Explore how {{specialty}} teams use it: {{vertical_url}}

— {{sender_name}}`,
  },
  {
    step: 5, dayOffset: 18, waitDaysAfter: 7,
    angle: "5-Minute EZ Quick Connect (No IT Project)",
    subject: "5-minute EHR Quick Connect for {{practice_name}}",
    text: `Hi {{first_name}},

Most practices delay fixing denial leakage because they dread a 90-day EHR IT integration.

PROclaim takes 5 minutes:
1. Create an account & e-sign the HIPAA release.
2. Send one 7-day AES-GCM encrypted EZ Quick Connect link to your biller/EHR admin (Epic, athenahealth, eClinicalWorks, NextGen, Waystar, Availity, etc.) — or drop an X12 835 file directly.
3. Connect Claude or your RCM workflow with one MCP token.

Zero VPNs. Zero monthly seat licenses.

Lock in {{practice_name}}'s {{credit_tier}} matching credit: {{signup_url}}

— {{sender_name}}`,
  },
  {
    step: 6, dayOffset: 25, waitDaysAfter: 9,
    angle: "Financial Math + Year-End $5,000 Credit Deadline",
    subject: "{{credit_tier}} protocol credit for {{practice_name}} (ends Dec 31)",
    text: `Hi {{first_name}},

Quick financial math for {{practice_name}}:
• Upfront platform cost: $0
• Pre-auth denials (CARC 15/197/198): 3%
• All other denials: 1/3
• Year-end matching credit (through Dec 31, 2026): up to {{credit_tier}} matched dollar-for-dollar against fees.

That means your first {{credit_tier}} in protocol fees is effectively covered 100% while you verify real recovery dollars on your own 835s.

Claim your credit tier here: {{signup_url}}

— {{sender_name}}`,
  },
  {
    step: 7, dayOffset: 34, waitDaysAfter: 0,
    angle: "Respectful Breakup + Free Forever Tools",
    subject: "Should I close {{practice_name}}'s file?",
    text: `Hi {{first_name}},

I've reached out a few times about automating claim verification and denial recovery at {{practice_name}} — I don't want to clutter your inbox if timing isn't right.

Even if we never work together, feel free to bookmark our free, no-login tools for your billing team:
• Free X12 835 ERA Decoder: {{decoder_url}}
• 12 CARC Denial Code Playbooks (197, 50, 16, 97, etc.): {{denials_url}}

Reply "later" if Q1 is better, or grab your {{credit_tier}} credit before Dec 31 here: {{signup_url}}

Wishing {{practice_name}} a strong close to the year,
— {{sender_name}}`,
  },
];

export interface RenderContext {
  origin: string;
  campaignId: string;
  sendId: string;
  senderName: string;
  physicalAddress: string;
  unsubToken: string;
  prospect: {
    first_name?: string | null;
    practice_name?: string | null;
    state?: string | null;
    specialty?: string | null;
    doctor_count?: number | null;
  };
}

function bonusLabel(n: number) {
  if (n >= 3) return "$5,000";
  if (n === 2) return "$2,500";
  return "$1,000";
}

function escHtml(s: string) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export function renderTouchEmail(touch: SequenceTouch, ctx: RenderContext) {
  const docs = Math.max(1, Number(ctx.prospect.doctor_count) || 3);
  const track = (destPath: string) => {
    const sep = destPath.includes("?") ? "&" : "?";
    const dest = `${ctx.origin}${destPath}${sep}utm_source=email_campaign&utm_medium=touch_${touch.step}&utm_campaign=${encodeURIComponent(ctx.campaignId)}`;
    return `${ctx.origin}/api/track/click/${encodeURIComponent(ctx.sendId)}?u=${encodeURIComponent(dest)}`;
  };
  const spec = (ctx.prospect.specialty || "medical").trim();
  const verticalSlug = /urgent/i.test(spec) ? "urgent-care" : /rcm|bill/i.test(spec) ? "rcm-agencies" : /ai|ehr|scribe/i.test(spec) ? "ai-ehr-builders" : "primary-care";

  const vars: Record<string, string> = {
    first_name: (ctx.prospect.first_name || "there").trim(),
    practice_name: (ctx.prospect.practice_name || "your practice").trim(),
    state: (ctx.prospect.state || "the US").trim(),
    specialty: spec,
    credit_tier: bonusLabel(docs),
    sender_name: ctx.senderName,
    roi_url: track("/#roi"),
    decoder_url: track("/tools/835-decoder"),
    em_url: track("/tools/em-calculator"),
    protocol_url: track("/protocol"),
    vertical_url: track(`/for/${verticalSlug}`),
    denials_url: track("/denials"),
    signup_url: track(`/signup?doctors=${docs}`),
  };

  const sub = (tpl: string) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
  const subject = sub(touch.subject);
  const unsubUrl = `${ctx.origin}/unsubscribe/${encodeURIComponent(ctx.unsubToken)}`;
  const bodyText = sub(touch.text) + `\n\n---\n${ctx.physicalAddress}\nUnsubscribe (1 click): ${unsubUrl}\n`;

  const htmlParagraphs = sub(touch.text)
    .split(/\n\n+/)
    .map((para) => {
      const linked = escHtml(para).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#0b7f86">$1</a>').replace(/\n/g, "<br>");
      return `<p style="margin:0 0 14px;line-height:1.6;color:#1e293b">${linked}</p>`;
    })
    .join("");

  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;max-width:600px;margin:0 auto;padding:20px;color:#0f172a">
${htmlParagraphs}
<hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0 14px">
<p style="font-size:12px;color:#64748b;margin:0">
  <strong>PROclaim</strong> · Medical Context Protocol &amp; Model — We're not a feature, we're a category.<br>
  ${escHtml(ctx.physicalAddress)} · <a href="${escHtml(unsubUrl)}" style="color:#64748b">Unsubscribe in 1 click</a>
</p>
<img src="${escHtml(ctx.origin)}/api/track/open/${encodeURIComponent(ctx.sendId)}.gif" width="1" height="1" alt="" style="display:block;border:0">
</body></html>`;

  return { subject, text: bodyText, html, unsubUrl };
}
