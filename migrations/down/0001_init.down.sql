-- Reverses 0001_init.sql. DESTRUCTIVE: take a D1 export first (docs/BACKUP_ROLLBACK.md).
DROP TABLE IF EXISTS migration_records;
DROP TABLE IF EXISTS migration_batches;
DROP TABLE IF EXISTS rate_limits;
DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS activation_events;
DROP TABLE IF EXISTS transfer_codes;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS licenses;
DROP TABLE IF EXISTS customers;
DROP TABLE IF EXISTS signing_keys;
DROP TABLE IF EXISTS legacy_public_keys;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS admin_sessions;
DROP TABLE IF EXISTS admins;
