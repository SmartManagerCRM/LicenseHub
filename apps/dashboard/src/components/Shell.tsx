"use client";
import { useEffect, useState, createContext, useContext } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api";

export type Me = { id: string; email: string; role: string };
const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx)!;

const NAV = [["/", "Overview"], ["/products/", "Products"], ["/licenses/", "Licenses"], ["/customers/", "Customers"], ["/migration/", "Migration"], ["/audit/", "Audit"]] as const;

export default function Shell({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const path = usePathname(); const router = useRouter();
  useEffect(() => { api<Me>("GET", "/api/admin/me").then(setMe).catch(() => router.replace("/login/")); }, [router]);
  if (!me) return <div className="login muted">Loading…</div>;
  return (
    <MeCtx.Provider value={me}>
      <div className="shell">
        <nav className="side">
          <div className="brand">SmartManager<small>License Hub</small></div>
          {NAV.map(([href, label]) => <Link key={href} href={href} className={path === href || (href !== "/" && path.startsWith(href)) ? "on" : ""}>{label}</Link>)}
          <div className="who">{me.email}<br />{me.role.replace("_", " ")} ·{" "}
            <a href="#" style={{ color: "inherit", textDecoration: "underline" }} onClick={async (e) => { e.preventDefault(); await api("POST", "/api/admin/logout"); router.replace("/login/"); }}>Sign out</a></div>
        </nav>
        <main className="main">{children}</main>
      </div>
    </MeCtx.Provider>
  );
}

export function Msg({ error, ok }: { error?: string | null; ok?: string | null }) {
  if (!error && !ok) return null;
  return <div className={`msg ${error ? "err" : "ok"}`} role={error ? "alert" : "status"}>{error ?? ok}</div>;
}
export const Badge = ({ s }: { s: string }) => <span className={`badge b-${s}`}>{s}</span>;
export function Modal({ title, onClose, children, top }: { title: string; onClose: () => void; children: React.ReactNode; top?: boolean }) {
  return (<div className="modal" style={top ? { zIndex: 20 } : undefined} onClick={onClose}><div className="card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
    <div className="row" style={{ justifyContent: "space-between" }}><h2>{title}</h2><button className="ghost sm" onClick={onClose}>Close</button></div>{children}</div></div>);
}
