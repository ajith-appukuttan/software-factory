-- Stage 12: the person's connected apps. Every secret is encrypted (TokenCipher), bound to its row.

CREATE TABLE connections (
  user_id      TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('connected', 'needs_reauth')),
  -- Who it's connected as, when the provider says (e.g. dana@acme.com). Shown in settings.
  account      TEXT,
  scopes       TEXT,
  -- Encrypted JSON: access_token, refresh_token, token_type, expires_at.
  tokens_enc   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, connector_id)
);

-- Sign-ins in progress: the random state, and the PKCE verifier (encrypted). Expire after 10 minutes.
CREATE TABLE oauth_states (
  state             TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  connector_id      TEXT NOT NULL,
  code_verifier_enc TEXT NOT NULL,
  return_to         TEXT NOT NULL,
  expires_at        TEXT NOT NULL
);

-- OAuth clients this server registered itself (dynamic client registration, e.g. Notion), one per connector.
CREATE TABLE oauth_clients (
  connector_id    TEXT PRIMARY KEY,
  issuer          TEXT NOT NULL,
  client_info_enc TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
