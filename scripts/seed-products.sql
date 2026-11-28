-- REVIEW BEFORE RUNNING. Not applied automatically. Creates the four products that exist today, using their EXISTING identifiers.
-- Personal AI has no product id in its licenses: the Android package name is used as the canonical id (confirm: docs/DECISIONS.md D6).
INSERT INTO products (id, code, name, android_package, domain, app_type, license_policy, default_license_type, max_devices, offline_support, offline_grace_days, legacy_formats, status, created_at) VALUES
 ('smartmanager-installments', 'SMI', 'SmartManager Installments', 'com.smartmanager.installments', NULL, 'android', 'device-bound', 'lifetime', 1, 1, 14, '["SMI-LIC"]', 'active', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('com.smartmanager.whatsappshoot.lifetime', 'WSS', 'WhatsApp Shoot', 'com.smartmanager.whatsappshoot', NULL, 'android', 'first-use', 'lifetime', 1, 1, 14, '["WSS1"]', 'active', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('smartmanager-whatsapp-video-funnel', 'WVF', 'WhatsApp Video Funnel', NULL, NULL, 'web', 'tenant-bound', 'lifetime', 1, 0, 3, '["SMLIC-RS256"]', 'active', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('com.smartmanager.ai', 'PAI', 'Personal AI Assistant', 'com.smartmanager.ai', NULL, 'android', 'device-bound', 'lifetime', 1, 1, 14, '["PAA-EC"]', 'active', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
