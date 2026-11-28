"use client";
import { useCallback, useEffect, useState } from "react";
import Shell, { Badge, Modal, Msg, useMe } from "@/components/Shell";
import { api, can, fmtDate, fmtTime } from "@/lib/api";

function Customers() {
  const me = useMe(); const [items, setItems] = useState<any[]>([]); const [q, setQ] = useState(""); const [err, setErr] = useState<string | null>(null);
  const [prof, setProf] = useState<any | null>(null); const [nw, setNw] = useState<any | null>(null);
  const load = useCallback(() => api("GET", `/api/admin/customers?q=${encodeURIComponent(q)}&limit=100`).then((r) => setItems(r.items)).catch((e) => setErr(e.message)), [q]);
  useEffect(() => { load(); }, [load]);
  return (<>
    <div className="row" style={{ justifyContent: "space-between" }}><div><h1>Customers</h1><p className="sub" style={{ margin: 0 }}>Profiles, purchased products and devices</p></div>{can(me.role, "admin") && <button onClick={() => setNw({ name: "" })}>New customer</button>}</div>
    <Msg error={err} /><div className="row"><input placeholder="Search name, email, reference…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "1 1 260px" }} /></div>
    <div className="tablewrap"><table><thead><tr><th>Name</th><th>Reference</th><th>Contact</th><th>Licenses</th><th>Source</th><th /></tr></thead><tbody>
      {items.map((c) => <tr key={c.id}><td><b>{c.name}</b><br /><span className="mono muted">{c.id}</span></td><td>{c.reference ?? "—"}</td><td>{c.email ?? c.phone ?? "—"}</td><td>{c.license_count}</td><td>{c.source?.startsWith("legacy") ? "legacy import" : "Hub"}</td>
        <td><button className="ghost sm" onClick={async () => setProf(await api("GET", `/api/admin/customers/${c.id}`))}>Profile</button></td></tr>)}
      {!items.length && <tr><td colSpan={6} className="muted">No customers</td></tr>}</tbody></table></div>
    {nw && <Modal title="New customer" onClose={() => setNw(null)}><div className="form">
      {(["name", "email", "phone", "reference", "notes"] as const).map((k) => <label key={k}>{k[0].toUpperCase() + k.slice(1)}<input value={nw[k] ?? ""} onChange={(e) => setNw({ ...nw, [k]: e.target.value })} /></label>)}
      <button onClick={async () => { try { await api("POST", "/api/admin/customers", Object.fromEntries(Object.entries(nw).filter(([, v]) => v))); setNw(null); load(); } catch (e: any) { setErr(e.message); } }}>Save</button></div></Modal>}
    {prof && <Modal title={prof.customer.name} onClose={() => setProf(null)}>
      <p className="muted">{prof.customer.email ?? ""} {prof.customer.phone ?? ""} {prof.customer.reference ? `· ref ${prof.customer.reference}` : ""}</p>
      <h2>Purchased products & license history</h2><div className="tablewrap"><table><tbody>{prof.licenses.map((l: any) => <tr key={l.id}><td>{l.product_name}<br /><span className="mono muted">{l.key_hint}</span></td><td>{l.license_type}</td><td><Badge s={l.status} /></td><td>{fmtDate(l.issued_at)} → {fmtDate(l.expires_at)}</td></tr>)}{!prof.licenses.length && <tr><td className="muted">No licenses</td></tr>}</tbody></table></div>
      <h2 style={{ marginTop: 16 }}>Device activations</h2><div className="tablewrap"><table><tbody>{prof.devices.map((d: any) => <tr key={d.license_id + d.id}><td className="mono">{d.id.slice(0, 12)}…</td><td><Badge s={d.status === "active" ? "active" : "suspended"} /></td><td>{fmtTime(d.activated_at)}</td></tr>)}{!prof.devices.length && <tr><td className="muted">No devices</td></tr>}</tbody></table></div></Modal>}
  </>);
}
export default function Page() { return <Shell><Customers /></Shell>; }
