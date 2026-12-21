# Proclaim (`/Users/zack/developer/Proclaim`) — Canonical Project Rules

Single canonical rulebook for `Proclaim` (symlinked by `CLAUDE.md` and `GEMINI.md`).

## Product & Deployment State
- **Brand:** PROclaim (rebranded 2026-12-21; proactive pre-claim checker, "Stop denials before they start") — *Medical Context Protocol & Model* ("We're not a feature, we're a category.").
- **Worker:** `proclaim` on Cloudflare account `942e50de2b259c5d0290bb04b5821ebe` (`zvalos` subdomain) → `https://proclaim.zvalos.workers.dev`
- **D1 Database:** `proclaim` (`05135acf-df6f-4180-82a3-2514982fca02`, WNAM); `migrations/0001_init.sql` applied.
- **R2:** Optional/disabled until enabled on the Cloudflare account (`Env.FILES` optional).
- **MCP Endpoint:** `POST /mcp` (Streamable HTTP JSON-RPC 2.0, 10 tools including `precheck_visit` and `scrub_claim`).
- **Live Demo Endpoint:** `POST /api/demo/precheck` (stateless, synthetic-only, 4,000-char cap).
- **Health Endpoint:** `GET /api/health`

## Key Paths
- `public/index.html` — Proclaim landing page + interactive MCP console + live model sandbox.
- `public/protocol.html` — Full 10-tool MCP + REST API specification and live health panel.
- `src/index.ts` — Hono Worker routes (auth, HIPAA gate, claims, uploads, MCP, quick connect, `/api/precheck`, `/api/claimcheck`, `/api/demo/precheck`).
- `src/mcp.ts` — 10-tool MCP server (`serverInfo.name = "proclaim"`).
- `src/precheck.ts` — AMA 2021 E/M, missed add-ons, Modifier 25 engine.
- `src/claimcheck.ts` — CMS-1500/837P & UB-04/837I scrubber + medical necessity + runtime NCCI/MUE loaders.
- `src/eras.ts` — X12 835 parser, CARC map, appeal drafting.
- `synthetic/` — 1,000 main + 1,000 held-out synthetic claims and scoring suite (must remain 100% exact/precision/recall).

## Rules
- Synthetic data only in repo: SSN area `666`, `TEST` IDs, `9`-prefix NPIs, `ISA15 = T`.
- Never commit real PHI or licensed CMS NCCI/MUE/LCD files.
- OpenEMR is GPL-3.0: reimplement ideas, never copy code.
- Keep `allowImportingTsExtensions: true` in `tsconfig.json`.
