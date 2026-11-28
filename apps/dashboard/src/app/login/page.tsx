"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { Msg } from "@/components/Shell";

export default function Login() {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <div className="login"><form className="card form" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null);
      try { await api("POST", "/api/admin/login", { email, password }); router.replace("/"); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
    }}>
      <h1>SmartManager License Hub</h1><p className="sub">Administrator sign in</p>
      <Msg error={err} />
      <label>Email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <button disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form></div>
  );
}
