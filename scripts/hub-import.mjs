#!/usr/bin/env node
// Imports legacy licenses into the License Hub through its admin API: login -> (optional public-key registration) -> dry run -> import -> reconcile.
// Secrets come from the environment, never from arguments or files in the repo:  HUB_ADMIN_EMAIL, HUB_ADMIN_PASSWORD
//
//   node scripts/hub-import.mjs --hub https://licenses.smartmanager.me --product smartmanager-whatsapp-video-funnel --format SMLIC-RS256 \
//        --tokens export.txt --source "Funnel D1 licenses 2026-11-28" --backup-ref "offline://backups/funnel-2026-11-28 (verified)" \
//        [--register-public-key funnel-public.pem --key-label "funnel production"] [--dry-run] [--yes]
//
// Without --yes the tool performs the DRY RUN ONLY and tells you what it would import. Tokens file: one license per blank-line-separated block.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export async function runImport(o, log = console.log) {
  const base = o.hub.replace(/\/$/, "");
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-hub-csrf": "1", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    const text = await res.text(); let data = text; try { data = JSON.parse(text); } catch {}
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data?.error ?? ""} ${data?.message ?? ""}`.trim());
    return data;
  };
  const text = o.tokensText ?? readFileSync(o.tokens, "utf8");
  const blocks = text.split(/\r?\n\s*\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!blocks.length) throw new Error("no tokens found in the tokens file");
  const sha = createHash("sha256").update(text).digest("hex");
  if (!o.backupRef) throw new Error("--backup-ref is required: a verified backup of the source register must exist before importing");

  await call("POST", "/api/admin/login", { email: o.email, password: o.password });
  if (o.publicKey) {
    const pem = o.publicKeyText ?? readFileSync(o.publicKey, "utf8");
    const spki = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    try { await call("POST", `/api/admin/products/${encodeURIComponent(o.product)}/legacy-keys`, { format: o.format, label: o.keyLabel ?? "imported", public_key: spki }); log("registered legacy public key"); }
    catch (e) { if (!/409/.test(e.message)) throw e; log("legacy public key already registered"); }
  }
  const payload = (dry) => ({ product_id: o.product, format: o.format, source: o.source, backup_ref: o.backupRef, source_sha256: sha, dry_run: dry, rows: blocks.map((token, i) => ({ ref: `row-${i + 1}`, token })) });
  const dry = await call("POST", "/api/admin/migration/import", payload(true));
  log(`DRY RUN: ${dry.imported} would import, ${dry.skipped_duplicate} duplicates, ${dry.errors} errors (of ${dry.source_count})`);
  for (const r of dry.results.filter((x) => x.status === "error")) log(`  ! ${r.ref}: ${r.error}`);
  if (!o.yes) { log("nothing was imported (re-run with --yes to import)."); return { dry }; }
  if (dry.errors > 0 && !o.allowErrors) throw new Error("dry run reported errors; fix them or pass --allow-errors");
  const real = await call("POST", "/api/admin/migration/import", payload(false));
  log(`IMPORTED: ${real.imported}, duplicates ${real.skipped_duplicate}, errors ${real.errors} (batch ${real.batch_id})`);
  const rec = await call("GET", `/api/admin/migration/batches/${real.batch_id}`);
  const r = rec.reconciliation;
  log(`RECONCILIATION: ${r.ok ? "CLEAN" : "NEEDS ATTENTION"}: source ${r.source_count} = imported ${r.counts.imported} + duplicates ${r.counts.skipped_duplicate} + errors ${r.counts.error}; verified from original tokens: ${r.verified}`);
  for (const p of r.problems) log(`  ! ${p.license_id}: ${p.problem}`);
  return { dry, real, reconciliation: r };
}

function parseArgs(argv) {
  const o = {}; const flags = new Set(["--dry-run", "--yes", "--allow-errors"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; if (!a.startsWith("--")) continue;
    if (flags.has(a)) { o[a.slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase())] = true; continue; }
    o[a.slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  return o;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = parseArgs(process.argv.slice(2));
  o.email = process.env.HUB_ADMIN_EMAIL; o.password = process.env.HUB_ADMIN_PASSWORD;
  for (const k of ["hub", "product", "format", "tokens", "source", "email", "password"]) if (!o[k]) { console.error(`missing ${k === "email" || k === "password" ? "HUB_ADMIN_" + k.toUpperCase() + " (environment)" : "--" + k}`); process.exit(2); }
  runImport(o).catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
}
