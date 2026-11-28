-- SmartManager License Hub: initial schema. Reverse with migrations/down/0001_init.down.sql.
-- All times are ISO-8601 UTC strings. Original legacy license tokens are stored verbatim (encrypted) and never altered.

CREATE TABLE admins (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin','admin','support','viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip_hash TEXT
);
CREATE INDEX idx_admin_sessions_admin ON admin_sessions(admin_id);

-- Product id is the CANONICAL existing identifier (e.g. smartmanager-installments). Short codes are aliases.
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  android_package TEXT,
  domain TEXT,
  app_type TEXT NOT NULL CHECK (app_type IN ('android','web','desktop','hybrid')),
  license_policy TEXT NOT NULL DEFAULT 'device-bound' CHECK (license_policy IN ('device-bound','first-use','tenant-bound')),
  default_license_type TEXT NOT NULL DEFAULT 'lifetime' CHECK (default_license_type IN ('lifetime','monthly','annual','trial')),
  max_devices INTEGER NOT NULL DEFAULT 1 CHECK (max_devices >= 1),
  offline_support INTEGER NOT NULL DEFAULT 0,
  offline_grace_days INTEGER NOT NULL DEFAULT 14,
  activation_requirements TEXT NOT NULL DEFAULT '{}',
  legacy_formats TEXT NOT NULL DEFAULT '[]',   -- which legacy adapters apply, e.g. ["SMI-LIC"]
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL
);

-- Public verification keys of legacy signers, per product. PUBLIC keys only. Never private keys.
CREATE TABLE legacy_public_keys (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  format TEXT NOT NULL,
  label TEXT NOT NULL,
  public_key_spki_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (product_id, format, public_key_spki_b64)
);

-- Hub signing keys (new licenses / offline certificates). Private halves live ONLY in Worker secrets.
CREATE TABLE signing_keys (
  kid TEXT PRIMARY KEY,
  alg TEXT NOT NULL,
  public_key_spki_b64 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','retired')),
  created_at TEXT NOT NULL
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  reference TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'hub',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_customers_name ON customers(name);
CREATE INDEX idx_customers_ref ON customers(reference);

CREATE TABLE licenses (
  id TEXT PRIMARY KEY,                         -- license id (legacy id preserved for imports)
  key_hash TEXT NOT NULL UNIQUE,               -- HMAC-SHA256(pepper, normalized key): lookup only
  key_hint TEXT NOT NULL,                      -- last 4 chars, for display
  key_enc TEXT NOT NULL,                       -- AES-GCM(master key) of the original key/token, retrievable by super admin
  product_id TEXT NOT NULL REFERENCES products(id),
  customer_id TEXT REFERENCES customers(id),
  license_type TEXT NOT NULL CHECK (license_type IN ('lifetime','monthly','annual','trial','term')), -- 'term' = imported legacy fixed-term license with explicit dates
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked','expired')),
  max_devices INTEGER NOT NULL DEFAULT 1,      -- 0 = unlimited/unknown (legacy first-use licenses)
  activation_count INTEGER NOT NULL DEFAULT 0, -- currently active devices
  offline_enabled INTEGER NOT NULL DEFAULT 0,
  cloud_enabled INTEGER NOT NULL DEFAULT 1,
  issued_at TEXT NOT NULL,
  starts_at TEXT,
  expires_at TEXT,                             -- NULL = never (lifetime)
  revision INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'hub',          -- hub | legacy:<format>:<batch id>
  is_legacy INTEGER NOT NULL DEFAULT 0,
  legacy_format TEXT,
  legacy_payload TEXT,                         -- original signed payload as parsed, informational
  migration_status TEXT NOT NULL DEFAULT 'native' CHECK (migration_status IN ('native','imported','verified','needs_review')),
  imported_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((license_type = 'lifetime' AND expires_at IS NULL) OR license_type <> 'lifetime')
);
CREATE INDEX idx_licenses_product ON licenses(product_id);
CREATE INDEX idx_licenses_customer ON licenses(customer_id);
CREATE INDEX idx_licenses_status ON licenses(status);
CREATE INDEX idx_licenses_issued ON licenses(issued_at);

CREATE TABLE devices (
  id TEXT NOT NULL,                             -- SHA-256(device public key), hex, truncated 32. Not unique alone: one phone can hold several licenses.
  license_id TEXT NOT NULL REFERENCES licenses(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  public_key_spki_b64 TEXT NOT NULL,            -- installation key (Android Keystore), proof of possession
  label TEXT,
  app_version TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','deactivated','transferred')),
  activated_at TEXT NOT NULL,
  last_verified_at TEXT,
  deactivated_at TEXT,
  PRIMARY KEY (license_id, id)
);
CREATE INDEX idx_devices_license ON devices(license_id);
CREATE INDEX idx_devices_activated ON devices(activated_at);

CREATE TABLE transfer_codes (
  code_hash TEXT PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES licenses(id),
  from_device_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE activation_events (
  id TEXT PRIMARY KEY,
  license_id TEXT,
  device_id TEXT,
  product_id TEXT,
  event TEXT NOT NULL,           -- activate | verify | deactivate | transfer_request | transfer_claim | denied:<reason> | admin_*
  detail TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_events_license ON activation_events(license_id);
CREATE INDEX idx_events_created ON activation_events(created_at);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  detail TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id);

CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE migration_batches (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  format TEXT NOT NULL,
  product_id TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,          -- checksum of the exported input file, ties the batch to a verified backup
  backup_ref TEXT NOT NULL,             -- where the verified backup of the source register is kept
  dry_run INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  source_count INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed','rolled_back')),
  actor_id TEXT
);

CREATE TABLE migration_records (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES migration_batches(id),
  source_ref TEXT NOT NULL,
  original_sha256 TEXT NOT NULL,
  license_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('imported','skipped_duplicate','error')),
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_migrec_batch ON migration_records(batch_id);
