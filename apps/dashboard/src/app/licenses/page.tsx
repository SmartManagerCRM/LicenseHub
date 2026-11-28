"use client";
import { useCallback, useEffect, useState } from "react";
import Shell, { Badge, Modal, Msg, useMe } from "@/components/Shell";
import { api, can, fmtDate, fmtTime } from "@/lib/api";

function Licenses() {
  const me = useMe();
  const [items, setItems] = useState<any[]>([]); const [total, setTotal] = useState(0); const [products, setProducts] = useState<any[]>([]); const [customers, setCustomers] = useState<any[]>([]);
  const [q, setQ] = useState(""); const [product, setProduct] = useState(""); const [status, setStatus] = useState(""); const [legacy, setLegacy] = useState(""); const [offset, setOffset] = useState(0);
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [off, setOff] = useState<any | null>(null); const [gen, setGen] = useState<any | null>(null); const [issued, setIssued] = useState<{ id: string; key: string }[] | null>(null); const [detail, setDetail] = useState<any | null>(null);
  const qs = useCallback((extra = "") => { const p = new URLSearchParams(); if (q) p.set("q", q); if (product) p.set("product", product); if (status) p.set("status", status); if (legacy) p.set("legacy", legacy); return p.toString() + extra; }, [q, product, status, legacy]);
  const load = useCallback(() => api("GET", `/api/admin/licenses?${qs(`&limit=25&offset=${offset}`)}`).then((r) => { setItems(r.items); setTotal(r.total); }).catch((e) => setErr(e.message)), [qs, offset]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api("GET", "/api/admin/products").then((r) => setProducts(r.items)); api("GET", "/api/admin/customers?limit=200").then((r) => setCustomers(r.items)).catch(() => {}); }, []);

  const act = async (id: string, path: string, body: any = {}, confirmMsg?: string) => {
    if (confirmMsg && !confirm(confirmMsg)) return; setErr(null);
    try { await api("POST", `/api/admin/licenses/${id}/${path}`, body); setOk("Done"); load(); if (detail) openDetail(id); } catch (e: any) { setErr(e.message); }
  };
  const openDetail = async (id: string) => { try { setDetail(await api("GET", `/api/admin/licenses/${id}`)); } catch (e: any) { setErr(e.message); } };
  const generate = async () => {
    setErr(null);
    try {
      const b: any = { product_id: gen.product_id, license_type: gen.license_type || undefined, customer_id: gen.customer_id || undefined, notes: gen.notes || undefined };
      if (gen.max_devices) b.max_devices = Number(gen.max_devices); if (gen.expires_at) b.expires_at = new Date(gen.expires_at).toISOString();
      const n = Number(gen.count || 1);
      const r = n > 1 ? await api("POST", "/api/admin/licenses/bulk", { ...b, count: n }) : await api("POST", "/api/admin/licenses", b);
      setIssued(n > 1 ? r.items : [{ id: r.license.id, key: r.key }]); setGen(null); load();
    } catch (e: any) { setErr(e.message); }
  };
  const exportCsv = async () => {
    try { const csv = await api<string>("GET", `/api/admin/licenses/export?${qs()}`); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "licenses.csv"; a.click(); } catch (e: any) { setErr(e.message); }
  };
  const issueOffline = async () => {
    setErr(null);
    try { const r = await api("POST", `/api/admin/licenses/${off.id}/offline-certificate`, { activation_request: off.request.trim(), identity_verified: off.verified, reason: off.reason || undefined }); setOff({ ...off, cert: r.certificate }); openDetail(off.id); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const reveal = async (id: string) => { if (!confirm("Reveal the license key? This is recorded in the audit log.")) return; try { const r = await api("POST", `/api/admin/licenses/${id}/reveal-key`); setIssued([{ id, key: r.license_key }]); } catch (e: any) { setErr(e.message); } };

  return (<>
    <div className="row" style={{ justifyContent: "space-between" }}><div><h1>Licenses</h1><p className="sub" style={{ margin: 0 }}>{total} total</p></div>
      <div className="row" style={{ margin: 0 }}>{can(me.role, "admin") && <button className="ghost" onClick={exportCsv}>Export CSV</button>}{can(me.role, "admin") && <button onClick={() => setGen({ product_id: products[0]?.id ?? "", license_type: "", count: 1 })}>Generate</button>}</div></div>
    <Msg error={err} ok={ok} />
    <div className="row"><input placeholder="Search id, customer, last 4…" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} style={{ flex: "1 1 220px" }} />
      <select value={product} onChange={(e) => { setProduct(e.target.value); setOffset(0); }}><option value="">All products</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}><option value="">Any status</option>{["active", "expired", "suspended", "revoked"].map((s) => <option key={s}>{s}</option>)}</select>
      <select value={legacy} onChange={(e) => { setLegacy(e.target.value); setOffset(0); }}><option value="">New + legacy</option><option value="0">New only</option><option value="1">Legacy only</option></select></div>
    <div className="tablewrap"><table><thead><tr><th>Key</th><th>Product</th><th>Customer</th><th>Type</th><th>Status</th><th>Devices</th><th>Expires</th><th /></tr></thead><tbody>
      {items.map((l) => <tr key={l.id}><td className="mono">{l.key_hint}{l.is_legacy && <><br /><span className="badge">legacy · {l.migration_status}</span></>}</td><td>{l.product_id}</td><td>{l.customer_name ?? <span className="muted">—</span>}</td><td>{l.license_type}</td><td><Badge s={l.status} /></td>
        <td>{l.activation_count}/{l.max_devices || "∞"}</td><td>{fmtDate(l.expires_at)}</td><td><button className="ghost sm" onClick={() => openDetail(l.id)}>Manage</button></td></tr>)}
      {!items.length && <tr><td colSpan={8} className="muted">No licenses match</td></tr>}</tbody></table></div>
    <div className="row" style={{ marginTop: 12 }}><button className="ghost sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>Previous</button><span className="muted">{total ? offset + 1 : 0}–{Math.min(offset + 25, total)} of {total}</span><button className="ghost sm" disabled={offset + 25 >= total} onClick={() => setOffset(offset + 25)}>Next</button></div>

    {gen && <Modal title="Generate license(s)" onClose={() => setGen(null)}><div className="form">
      <label>Product<select value={gen.product_id} onChange={(e) => setGen({ ...gen, product_id: e.target.value })}>{products.filter((p) => p.status === "active").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Type (blank = product default)<select value={gen.license_type} onChange={(e) => setGen({ ...gen, license_type: e.target.value })}><option value="">Product default</option>{["lifetime", "monthly", "annual", "trial"].map((s) => <option key={s}>{s}</option>)}</select></label>
      <label>Customer<select value={gen.customer_id ?? ""} onChange={(e) => setGen({ ...gen, customer_id: e.target.value })}><option value="">None</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Max devices (blank = product default)<input type="number" min={1} value={gen.max_devices ?? ""} onChange={(e) => setGen({ ...gen, max_devices: e.target.value })} /></label>
      {gen.license_type && gen.license_type !== "lifetime" && <label>Custom expiry (optional)<input type="date" value={gen.expires_at ?? ""} onChange={(e) => setGen({ ...gen, expires_at: e.target.value })} /></label>}
      <label>How many (1–100)<input type="number" min={1} max={100} value={gen.count} onChange={(e) => setGen({ ...gen, count: e.target.value })} /></label>
      <label>Notes<input value={gen.notes ?? ""} onChange={(e) => setGen({ ...gen, notes: e.target.value })} /></label>
      <button onClick={generate}>Generate</button></div></Modal>}

    {issued && <Modal top title={issued.length > 1 ? `${issued.length} license keys` : "License key"} onClose={() => setIssued(null)}>
      <p className="muted">Copy now. The key is stored encrypted; only a super admin can reveal it again, and each reveal is audited.</p>
      <div className="form">{issued.map((i) => <div className="key" key={i.id}>{i.key}</div>)}</div>
      <div className="row" style={{ marginTop: 12 }}><button onClick={() => navigator.clipboard?.writeText(issued.map((i) => i.key).join("\n"))}>Copy</button></div></Modal>}

    {off && <Modal top title="Offline activation (app without internet)" onClose={() => setOff(null)}><div className="form">
      <p className="muted">The customer shows the app's <b>activation request code</b> (starts with SMH-ACT1). Verify the customer first. The certificate you create works only on that device. Re-issuing for the same device (e.g. after a renewal) does not use another device slot.</p>
      <label>Activation request code<textarea value={off.request} onChange={(e) => setOff({ ...off, request: e.target.value, cert: undefined })} placeholder="SMH-ACT1.…" /></label>
      <label>Reason / how the customer was verified<input value={off.reason} onChange={(e) => setOff({ ...off, reason: e.target.value })} placeholder="e.g. invoice INV-123 and phone call" /></label>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={off.verified} onChange={(e) => setOff({ ...off, verified: e.target.checked })} /> I verified this customer</label>
      {!off.cert && <button disabled={!off.verified || off.request.trim().length < 20} onClick={issueOffline}>Create certificate</button>}
      {off.cert && <><p className="muted">Send this to the customer (message, email or file). They paste it in the app's License screen.</p><div className="key" style={{ fontSize: 11 }}>{off.cert}</div>
        <div className="row"><button onClick={() => navigator.clipboard?.writeText(off.cert)}>Copy</button></div></>}</div></Modal>}

    {detail && <Modal title="License" onClose={() => setDetail(null)}>
      <p><b>{detail.license.product_id}</b> · ••••{detail.license.key_hint.slice(-4)} <Badge s={detail.license.status} /></p>
      <p className="muted">{detail.license.license_type} · issued {fmtDate(detail.license.issued_at)} · expires {fmtDate(detail.license.expires_at)} · revision {detail.license.revision}{detail.license.is_legacy ? ` · legacy (${detail.license.legacy_format})` : ""}</p>
      <div className="row">
        {can(me.role, "support") && detail.license.stored_status === "active" && <button className="ghost sm" onClick={() => act(detail.license.id, "suspend", { reason: prompt("Reason?") || undefined })}>Suspend</button>}
        {can(me.role, "support") && detail.license.stored_status === "suspended" && <button className="ghost sm" onClick={() => act(detail.license.id, "reinstate")}>Reinstate</button>}
        {can(me.role, "admin") && detail.license.license_type !== "lifetime" && <button className="ghost sm" onClick={() => act(detail.license.id, "renew", { months: Number(prompt("Extend by how many months?", "12")) || 12 })}>Renew</button>}
        {can(me.role, "admin") && <button className="ghost sm" onClick={() => { const id = prompt("Customer id to transfer to (see Customers page)"); if (id) act(detail.license.id, "transfer", { to_customer_id: id }); }}>Transfer</button>}
        {can(me.role, "admin") && detail.license.stored_status === "active" && <button className="ghost sm" onClick={() => setOff({ id: detail.license.id, request: "", verified: false, reason: "" })}>Offline activation</button>}
        {can(me.role, "super_admin") && <button className="ghost sm" onClick={() => reveal(detail.license.id)}>Reveal key</button>}
        {can(me.role, "super_admin") && detail.license.stored_status !== "revoked" && <button className="danger sm" onClick={() => act(detail.license.id, "revoke", { reason: prompt("Reason?") || undefined }, "Revoking is FINAL and cannot be undone. Continue?")}>Revoke</button>}
      </div>
      <h2>Devices ({detail.license.activation_count}/{detail.license.max_devices || "∞"})</h2>
      <div className="tablewrap"><table><tbody>{detail.devices.map((d: any) => <tr key={d.id}><td className="mono">{d.id.slice(0, 12)}…<br />{d.label ?? ""}</td><td><Badge s={d.status === "active" ? "active" : "suspended"} /></td><td>{fmtTime(d.last_verified_at)}</td>
        <td>{can(me.role, "support") && d.status === "active" && <button className="ghost sm" onClick={() => act(detail.license.id, `devices/${d.id}/deactivate`, { reason: prompt("Reason (e.g. lost phone, identity verified)") || undefined })}>Release</button>}</td></tr>)}{!detail.devices.length && <tr><td className="muted">No devices</td></tr>}</tbody></table></div>
      <h2 style={{ marginTop: 16 }}>Recent events</h2><div className="mono">{detail.events.slice(0, 10).map((e: any, i: number) => <div key={i}>{fmtTime(e.created_at)} · {e.event}</div>)}</div></Modal>}
  </>);
}
export default function Page() { return <Shell><Licenses /></Shell>; }
