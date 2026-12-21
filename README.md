# PROclaim — Medical Context Protocol & Model

> **We're not a feature, we're a category.**

One Cloudflare Worker serves the marketing & interactive live-model website (`public/`), the JSON REST API (`src/index.ts`), the deterministic clinical-to-claim model (`src/precheck.ts`, `src/claimcheck.ts`), and a remote Streamable HTTP MCP server (`src/mcp.ts`). Storage: **Cloudflare D1** (`proclaim`), optional **R2**.

Live URL: `https://proclaim.zvalos.workers.dev`

## What PROclaim Does
- **Medical Context Protocol (`POST /mcp`):** Streamable HTTP JSON-RPC 2.0 server with 10 tools (`precheck_visit`, `scrub_claim`, `get_summary`, `list_claims`, `get_claim`, `update_claim_status`, `add_denial`, `parse_835`, `draft_appeal`, `list_connections`).
- **Medical Context Model (`src/precheck.ts`, `src/claimcheck.ts`):**
  - AMA 2021 E/M auditing (MDM 2-of-3 or total time), negation-aware, flagging under-coding and over-coding with exact quoted note evidence.
  - Missed in-office add-ons and Modifier 25 verification.
  - CMS-1500/837P & UB-04/837I scrubber (NPI Luhn check, ICD-10 7th character, diagnosis pointers, timely filing, medical necessity, duplicates, runtime CMS NCCI/MUE loaders).
  - Scores **100% exact match / precision / recall** on 1,000 main + 1,000 held-out synthetic claims (`synthetic/`).
- **Interactive Live Model Sandbox (`/#live-model` & `POST /api/demo/precheck`):** Stateless synthetic-only playground executing the real `precheckVisit` model on the Worker.
- **Denial Recovery & Ingest:** X12 835 / CSV upload, `POST /api/ingest` (`X-Ingest-Key`), 7-day AES-GCM encrypted EZ Quick Connect links, CARC triage, and appeal drafting.

## Connect an MCP Client
```bash
claude mcp add --transport http proclaim https://proclaim.zvalos.workers.dev/mcp \
  --header "Authorization: Bearer <token>"
```

## Run Locally
```bash
npm install
cp .dev.vars.example .dev.vars   # set ENCRYPTION_KEY (openssl rand -base64 32)
npm run db:migrate:local
npm run dev                      # http://localhost:8787
npm run typecheck
npm run test:precheck
npm run test:synthetic
npm test                         # 31-check end-to-end smoke test against wrangler dev
```

## Deploy
```bash
npm run db:migrate:remote
npm run deploy
```

## Before Production PHI
This is a functional scaffold and protocol implementation, not yet a HIPAA-certified production environment:
- Execute a BAA with Cloudflare covering Workers and D1 (and R2 if enabled).
- Have healthcare counsel review `HIPAA_FORM_TEXT` in `src/lib.ts` and billing/credit terms.
- Add WAF/Turnstile login rate limiting, email verification, password reset, MFA, and 6-year HIPAA retention controls.
- Keep licensed CMS NCCI/MUE/LCD files out of the repo and load them at runtime.
