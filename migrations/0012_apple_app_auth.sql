ALTER TABLE users ADD COLUMN apple_sub TEXT;
CREATE UNIQUE INDEX users_apple_sub ON users(apple_sub) WHERE apple_sub IS NOT NULL;
-- One-time codes that hand a sign-in from the system sheet to the iOS app's web session.
CREATE TABLE app_auth_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
