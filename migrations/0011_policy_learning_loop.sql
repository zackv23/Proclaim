-- 0011_policy_learning_loop.sql
-- Payer medical policy store, appeal outcome log, and auto-learned shadow rules.

CREATE TABLE IF NOT EXISTS payer_policies (
  id TEXT PRIMARY KEY,
  payer TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  title TEXT NOT NULL,
  cpt_codes TEXT NOT NULL DEFAULT '[]',
  carc_codes TEXT NOT NULL DEFAULT '[]',
  effective_date TEXT,
  source_url TEXT,
  criteria_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (payer, policy_id)
);
CREATE INDEX IF NOT EXISTS idx_payer_policies_payer ON payer_policies(payer);

CREATE TABLE IF NOT EXISTS appeal_outcomes (
  id TEXT PRIMARY KEY,
  practice_id TEXT NOT NULL REFERENCES practices(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL,
  payer TEXT NOT NULL,
  cpt_code TEXT NOT NULL,
  icd10_codes TEXT NOT NULL DEFAULT '[]',
  modifiers TEXT NOT NULL DEFAULT '[]',
  carc TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('overturned', 'upheld', 'partial')),
  policy_id TEXT,
  winning_evidence TEXT,
  recovered_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_appeal_outcomes_lookup ON appeal_outcomes(payer, cpt_code, carc);
CREATE INDEX IF NOT EXISTS idx_appeal_outcomes_practice ON appeal_outcomes(practice_id, created_at);

CREATE TABLE IF NOT EXISTS shadow_rules (
  id TEXT PRIMARY KEY,
  payer TEXT NOT NULL,
  cpt_code TEXT NOT NULL,
  carc TEXT NOT NULL,
  required_modifier TEXT,
  required_evidence TEXT,
  denial_count INTEGER NOT NULL DEFAULT 0,
  overturn_count INTEGER NOT NULL DEFAULT 0,
  confidence REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (payer, cpt_code, carc)
);
CREATE INDEX IF NOT EXISTS idx_shadow_rules_active ON shadow_rules(active, payer, cpt_code);
