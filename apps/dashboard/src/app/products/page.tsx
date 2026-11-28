"use client";
import { useCallback, useEffect, useState } from "react";
import Shell, { Badge, Modal, Msg, useMe } from "@/components/Shell";
import { api, can } from "@/lib/api";

const EMPTY = { id: "", code: "", name: "", android_package: "", domain: "", app_type: "android", license_policy: "device-bound", default_license_type: "lifetime", max_devices: 1, offline_support: true, offline_grace_days: 14 };

function Products() {
  const me = useMe(); const [items, setItems] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null); const [isNew, setIsNew] = useState(false);
  const load = useCallback(() => api("GET", "/api/admin/products").then((r) => setItems(r.items)).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const save = async () => {
    setErr(null);
    try {
      const b = { ...edit, code: edit.code || undefined, android_package: edit.android_package || null, domain: edit.domain || null, max_devices: Number(edit.max_devices), offline_grace_days: Number(edit.offline_grace_days) };
      if (isNew) await api("POST", "/api/admin/products", b);
      else { const { id, license_count, created_at, legacy_formats, activation_requirements, ...patch } = b; await api("PATCH", `/api/admin/products/${encodeURIComponent(id)}`, patch); }
      setEdit(null); setOk("Saved"); load();
    } catch (e: any) { setErr(e.message); }
  };
  const toggle = async (p: any) => { try { await api("PATCH", `/api/admin/products/${encodeURIComponent(p.id)}`, { status: p.status === "active" ? "inactive" : "active" }); load(); } catch (e: any) { setErr(e.message); } };
  const f = (k: string, v: any) => setEdit({ ...edit, [k]: v });
  return (<>
    <div className="row" style={{ justifyContent: "space-between" }}><div><h1>Products</h1><p className="sub" style={{ margin: 0 }}>One record per SmartManager application</p></div>
      {can(me.role, "super_admin") && <button onClick={() => { setEdit({ ...EMPTY }); setIsNew(true); }}>New product</button>}</div>
    <Msg error={err} ok={ok} />
    <div className="tablewrap"><table><thead><tr><th>Product</th><th>Type</th><th>Policy</th><th>Default</th><th>Devices</th><th>Offline</th><th>Licenses</th><th>Status</th><th /></tr></thead><tbody>
      {items.map((p) => <tr key={p.id}><td><b>{p.name}</b><br /><span className="mono muted">{p.id}{p.code ? ` · ${p.code}` : ""}</span>{p.android_package && <><br /><span className="mono muted">{p.android_package}</span></>}</td>
        <td>{p.app_type}</td><td>{p.license_policy}</td><td>{p.default_license_type}</td><td>{p.max_devices}</td><td>{p.offline_support ? `${p.offline_grace_days} d grace` : "No"}</td><td>{p.license_count}</td><td><Badge s={p.status === "active" ? "active" : "suspended"} /></td>
        <td>{can(me.role, "admin") && <><button className="ghost sm" onClick={() => { setEdit({ ...p }); setIsNew(false); }}>Edit</button>{" "}<button className="ghost sm" onClick={() => toggle(p)}>{p.status === "active" ? "Deactivate" : "Activate"}</button></>}</td></tr>)}
    </tbody></table></div>
    {edit && <Modal title={isNew ? "New product" : `Edit ${edit.name}`} onClose={() => setEdit(null)}><div className="form">
      <label>Product ID (permanent){<input value={edit.id} disabled={!isNew} onChange={(e) => f("id", e.target.value)} placeholder="smartmanager-new-app" />}</label>
      <label>Short code (optional)<input value={edit.code ?? ""} onChange={(e) => f("code", e.target.value.toUpperCase())} maxLength={12} /></label>
      <label>Name<input value={edit.name} onChange={(e) => f("name", e.target.value)} /></label>
      <label>Android package<input value={edit.android_package ?? ""} onChange={(e) => f("android_package", e.target.value)} /></label>
      <label>Application domain<input value={edit.domain ?? ""} onChange={(e) => f("domain", e.target.value)} /></label>
      <label>Application type<select value={edit.app_type} onChange={(e) => f("app_type", e.target.value)}>{["android", "web", "desktop", "hybrid"].map((x) => <option key={x}>{x}</option>)}</select></label>
      <label>License policy<select value={edit.license_policy} onChange={(e) => f("license_policy", e.target.value)}>{["device-bound", "first-use", "tenant-bound"].map((x) => <option key={x}>{x}</option>)}</select></label>
      <label>Default license type<select value={edit.default_license_type} onChange={(e) => f("default_license_type", e.target.value)}>{["lifetime", "monthly", "annual", "trial"].map((x) => <option key={x}>{x}</option>)}</select></label>
      <label>Maximum devices<input type="number" min={1} value={edit.max_devices} onChange={(e) => f("max_devices", e.target.value)} /></label>
      <label>Offline grace for subscriptions (days)<input type="number" min={1} value={edit.offline_grace_days} onChange={(e) => f("offline_grace_days", e.target.value)} /></label>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={!!edit.offline_support} onChange={(e) => f("offline_support", e.target.checked)} /> Offline support</label>
      <button onClick={save}>Save</button></div></Modal>}
  </>);
}
export default function Page() { return <Shell><Products /></Shell>; }
