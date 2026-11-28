"use client";
import { useCallback, useEffect, useState } from "react";
import Shell, { Badge, Modal, Msg, useMe } from "@/components/Shell";
import { api, can, fmtTime } from "@/lib/api";

function sha256Hex(s: string) { return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)).then((b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("")); }
const FORMATS = [["SMI-LIC", "Installments (.smilic)"], ["WSS1", "WhatsApp Shoot (WSS1)"], ["SMLIC-RS256", "Video Funnel (.smlic)"], ["PAA-EC", "Personal AI"]];

function Migration() {
  const me = useMe(); const [inv, setInv] = useState<any[]>([]); const [batches, setBatches] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [rep, setRep] = useState<any | null>(null); const [imp, setImp] = useState<any | null>(null); const [products, setProducts] = useState<any[]>([]);
  const load = useCallback(() => { api("GET", "/api/admin/migration/inventory").then((r) => setInv(r.items)); api("GET", "/api/admin/migration/batches").then((r) => setBatches(r.items)).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { load(); api("GET", "/api/admin/products").then((r) => setProducts(r.items)); }, [load]);
  const run = async (dry: boolean) => {
    setErr(null); setOk(null);
    try {
      const rows = imp.text.split(/\r?\n\s*\r?\n/).map((s: string) => s.trim()).filter(Boolean).map((t: string, i: number) => ({ ref: `row-${i + 1}`, token: t }));
      const r = await api("POST", "/api/admin/migration/import", { product_id: imp.product_id, format: imp.format, source: imp.source, backup_ref: imp.backup_ref, source_sha256: await sha256Hex(imp.text), dry_run: dry, rows });
      setOk(`${dry ? "Dry run" : "Import"}: ${r.imported} imported, ${r.skipped_duplicate} duplicates, ${r.errors} errors (batch ${r.batch_id.slice(0, 8)})`); setImp(null); load();
    } catch (e: any) { setErr(e.message); }
  };
  return (<>
    <h1>Migration</h1><p className="sub">Import existing licenses without changing any customer entitlement. Every import needs a verified backup reference.</p>
    <Msg error={err} ok={ok} />
    <div className="row">{can(me.role, "super_admin") && <button onClick={() => setImp({ product_id: products[0]?.id ?? "", format: "SMI-LIC", source: "", backup_ref: "", text: "" })}>New import</button>}</div>
    <h2>Legacy license inventory</h2>
    <div className="tablewrap"><table><thead><tr><th>Product</th><th>Format</th><th>Status</th><th>Licenses</th></tr></thead><tbody>{inv.map((r, i) => <tr key={i}><td>{r.product_id}</td><td>{r.legacy_format}</td><td><Badge s={r.migration_status === "verified" ? "active" : "suspended"} /> {r.migration_status}</td><td>{r.n}</td></tr>)}{!inv.length && <tr><td colSpan={4} className="muted">Nothing imported yet</td></tr>}</tbody></table></div>
    <h2 style={{ marginTop: 22 }}>Import batches</h2>
    <div className="tablewrap"><table><thead><tr><th>Started</th><th>Source</th><th>Rows</th><th>Imported</th><th>Dup.</th><th>Errors</th><th>Status</th><th /></tr></thead><tbody>{batches.map((b) => <tr key={b.id}><td>{fmtTime(b.started_at)}</td><td>{b.source}<br /><span className="mono muted">{b.format} · {b.product_id}{b.dry_run ? " · dry run" : ""}</span></td><td>{b.source_count}</td><td>{b.imported_count}</td><td>{b.skipped_count}</td><td>{b.error_count}</td><td><Badge s={b.status === "completed" ? "active" : "suspended"} /> {b.status}</td>
      <td><button className="ghost sm" onClick={async () => setRep(await api("GET", `/api/admin/migration/batches/${b.id}`))}>Reconcile</button>{" "}{can(me.role, "super_admin") && !b.dry_run && b.status === "completed" && <button className="ghost sm" onClick={async () => { if (confirm("Roll back this batch? Only untouched imported licenses are removed.")) { try { await api("POST", `/api/admin/migration/batches/${b.id}/rollback`, {}); load(); } catch (e: any) { setErr(e.message); } } }}>Roll back</button>}</td></tr>)}{!batches.length && <tr><td colSpan={8} className="muted">No batches</td></tr>}</tbody></table></div>
    {rep && <Modal title="Reconciliation report" onClose={() => setRep(null)}>
      <p><Badge s={rep.reconciliation.ok ? "active" : "error"} /> {rep.reconciliation.ok ? "All records reconcile" : "Needs attention"}</p>
      <p className="muted">Source rows {rep.reconciliation.source_count} = imported {rep.reconciliation.counts.imported} + duplicates {rep.reconciliation.counts.skipped_duplicate} + errors {rep.reconciliation.counts.error} ({rep.reconciliation.accounted_for_all ? "all accounted for" : "MISMATCH"}) · verified against original keys: {rep.reconciliation.verified}</p>
      <p className="mono muted">Backup: {rep.reconciliation.batch.backup_ref}<br />Source sha256: {rep.reconciliation.batch.source_sha256}</p>
      {rep.reconciliation.problems.length > 0 && <><h2>Problems</h2>{rep.reconciliation.problems.map((p: any, i: number) => <div key={i} className="mono">{p.license_id}: {p.problem}</div>)}</>}
      <h2 style={{ marginTop: 14 }}>Validation errors & records</h2><div className="tablewrap"><table><tbody>{rep.records.map((r: any, i: number) => <tr key={i}><td>{r.source_ref}</td><td><Badge s={r.status === "imported" ? "active" : r.status === "error" ? "error" : "suspended"} /> {r.status}</td><td className="muted">{r.error ?? ""}</td></tr>)}</tbody></table></div></Modal>}
    {imp && <Modal title="Import legacy licenses" onClose={() => setImp(null)}><div className="form">
      <p className="muted">Register the product's legacy <b>public</b> key first (never a private key). Do a dry run before importing.</p>
      <label>Product<select value={imp.product_id} onChange={(e) => setImp({ ...imp, product_id: e.target.value })}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Format<select value={imp.format} onChange={(e) => setImp({ ...imp, format: e.target.value })}>{FORMATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <label>Source description<input value={imp.source} onChange={(e) => setImp({ ...imp, source: e.target.value })} placeholder="Installments register export 2026-11-28" /></label>
      <label>Verified backup reference (required)<input value={imp.backup_ref} onChange={(e) => setImp({ ...imp, backup_ref: e.target.value })} placeholder="where the verified backup is kept" /></label>
      <label>License tokens (separate each with a blank line, max 200)<textarea value={imp.text} onChange={(e) => setImp({ ...imp, text: e.target.value })} /></label>
      <div className="row"><button className="ghost" onClick={() => run(true)}>Dry run</button><button onClick={() => run(false)}>Import</button></div></div></Modal>}
  </>);
}
export default function Page() { return <Shell><Migration /></Shell>; }
