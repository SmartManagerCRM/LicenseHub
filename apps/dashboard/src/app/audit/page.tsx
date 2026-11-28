"use client";
import { useEffect, useState } from "react";
import Shell, { Msg } from "@/components/Shell";
import { api, fmtTime } from "@/lib/api";

const KINDS = [["", "Administrative actions"], ["license", "License changes"], ["activations", "Activation events"], ["migration", "Migration events"]];
function Audit() {
  const [kind, setKind] = useState(""); const [items, setItems] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setErr(null); api("GET", `/api/admin/audit?kind=${kind}&limit=200`).then((r) => setItems(r.items)).catch((e) => setErr(e.message)); }, [kind]);
  return (<>
    <h1>Audit</h1><p className="sub">Append-only record of who did what</p><Msg error={err} />
    <div className="row">{KINDS.map(([k, l]) => <button key={k} className={kind === k ? "" : "ghost"} onClick={() => setKind(k)}>{l}</button>)}</div>
    <div className="tablewrap"><table><thead><tr><th>When</th><th>{kind === "activations" ? "Event" : "Actor"}</th><th>{kind === "activations" ? "License" : "Action"}</th><th>Detail</th></tr></thead><tbody>
      {items.map((a) => <tr key={a.id}><td>{fmtTime(a.created_at)}</td><td>{a.actor_email ?? a.event}</td><td>{a.action ?? <span className="mono">{a.license_id?.slice(0, 8)}</span>}{a.entity && <><br /><span className="mono muted">{a.entity} {a.entity_id?.slice(0, 12)}</span></>}</td><td className="mono muted" style={{ maxWidth: 420, wordBreak: "break-word" }}>{a.detail}</td></tr>)}
      {!items.length && <tr><td colSpan={4} className="muted">No entries</td></tr>}</tbody></table></div>
  </>);
}
export default function Page() { return <Shell><Audit /></Shell>; }
