"use client";
import { useEffect, useState } from "react";
import Shell, { Msg } from "@/components/Shell";
import { api, fmtTime } from "@/lib/api";

function Overview() {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api("GET", "/api/admin/dashboard").then(setD).catch((e) => setErr(e.message)); }, []);
  const stats: [string, string][] = d ? [["Products", d.products], ["Licenses", d.licenses], ["Active", d.active], ["Expired", d.expired], ["Suspended", d.suspended], ["Revoked", d.revoked], ["Active devices", d.activations], ["Legacy (imported)", d.legacy]] : [];
  return (<>
    <h1>Overview</h1><p className="sub">Licensing across all SmartManager applications</p><Msg error={err} />
    <div className="grid">{stats.map(([l, n]) => <div className="card stat" key={l}><div className="n">{n}</div><div className="l">{l}</div></div>)}</div>
    {d && <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(320px,1fr))" }}>
      <div className="card"><h2>Recently issued licenses</h2><div className="tablewrap"><table><tbody>{d.recent_licenses.map((l: any) => <tr key={l.id}><td className="mono">••••{l.key_hint}</td><td>{l.product_id}<br /><span className="muted">{l.customer_name ?? "No customer"}</span></td><td>{l.license_type}</td><td>{fmtTime(l.issued_at)}</td></tr>)}{!d.recent_licenses.length && <tr><td className="muted">None yet</td></tr>}</tbody></table></div></div>
      <div className="card"><h2>Recently activated devices</h2><div className="tablewrap"><table><tbody>{d.recent_devices.map((x: any) => <tr key={x.license_id + x.id}><td className="mono">{x.id.slice(0, 10)}…</td><td>{x.product_id}</td><td>{fmtTime(x.activated_at)}</td></tr>)}{!d.recent_devices.length && <tr><td className="muted">None yet</td></tr>}</tbody></table></div></div>
    </div>}
  </>);
}
export default function Page() { return <Shell><Overview /></Shell>; }
