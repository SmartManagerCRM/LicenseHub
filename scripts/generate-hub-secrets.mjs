#!/usr/bin/env node
// Generates the Hub's secrets LOCALLY. Prints them once; nothing is written to disk or sent anywhere.
// Store each value with:  npx wrangler secret put <NAME>   (never commit them, never paste them in chat).
import { webcrypto as c } from "node:crypto";
const b64 = (u8) => Buffer.from(u8).toString("base64");
const rnd = () => b64(c.getRandomValues(new Uint8Array(32)));
const kp = await c.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const jwk = await c.subtle.exportKey("jwk", kp.privateKey);
const spki = new Uint8Array(await c.subtle.exportKey("spki", kp.publicKey));
const kid = Buffer.from(await c.subtle.digest("SHA-256", spki)).toString("hex").slice(0, 8);
console.log(`# --- SECRETS (put each with: wrangler secret put NAME) ---
HUB_MASTER_KEY=${rnd()}
HUB_KEY_PEPPER=${rnd()}
BOOTSTRAP_TOKEN=${Buffer.from(c.getRandomValues(new Uint8Array(24))).toString("base64url")}
HUB_SIGNING_KID=${kid}
HUB_SIGNING_PRIVATE_JWK=${JSON.stringify(jwk)}

# --- PUBLIC (safe to share / embed in apps / register via POST /api/admin/signing-keys) ---
kid=${kid}
public_key_spki_base64=${b64(spki)}

# BACK UP HUB_MASTER_KEY and HUB_KEY_PEPPER offline: losing the master key makes stored license keys unrecoverable,
# losing the pepper makes every key lookup fail. See docs/BACKUP_ROLLBACK.md.`);
