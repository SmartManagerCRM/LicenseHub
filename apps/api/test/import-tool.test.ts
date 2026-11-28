import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";
import { handle } from "../src";
import { makeEnv, loginAs } from "./helpers";
import { b64urlEncode } from "../src/lib/util";
// @ts-expect-error plain ESM script
import { runImport } from "../../../scripts/hub-import.mjs";

describe("scripts/hub-import.mjs against the real Hub handler (RS256 .smlic, like the Video Funnel)", () => {
  it("dry run by default; --yes imports and reconciles clean; refuses without a backup reference", async () => {
    const env = await makeEnv(); const root = await loginAs(env, "super_admin");
    const P = "smartmanager-whatsapp-video-funnel";
    await root.call("POST", "/api/admin/products", { id: P, name: "Funnel", app_type: "web", license_policy: "tenant-bound" });
    const kp = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = kp.publicKey.export({ type: "spki", format: "pem" }) as string;
    const jws = (lid: string) => { const h = b64urlEncode(Buffer.from('{"alg":"RS256","typ":"JWT"}')), p = b64urlEncode(Buffer.from(JSON.stringify({ lid, pid: P, client_name: "Acme", tenant_id: "t1", tenant_slug: "acme", iat: 1760000000, type: "LIFETIME", features: [], max_numbers: 1 })));
      return `${h}.${p}.${b64urlEncode(sign("sha256", Buffer.from(`${h}.${p}`), kp.privateKey))}`; };
    const server = createServer(async (rq, rs) => {
      const chunks: Buffer[] = []; for await (const c of rq) chunks.push(c as Buffer);
      const headers = new Headers(); for (const [k, v] of Object.entries(rq.headers)) if (typeof v === "string") headers.set(k, v);
      headers.set("cf-connecting-ip", "7.7.7.7");
      const res = await handle(new Request(`http://x${rq.url}`, { method: rq.method, headers, body: ["GET", "HEAD"].includes(rq.method!) ? undefined : Buffer.concat(chunks) }), env);
      const out: Record<string, string> = {}; res.headers.forEach((v, k) => (out[k] = v)); rs.writeHead(res.status, out); rs.end(Buffer.from(await res.arrayBuffer()));
    }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const hub = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const base = { hub, product: P, format: "SMLIC-RS256", source: "test", email: "root@test.example", password: "correct horse battery", publicKeyText: pem, publicKey: "inline", keyLabel: "k",
        tokensText: `${jws("lic_1")}\n\n${jws("lic_2")}\n`, backupRef: "offline://verified" };
      const lines: string[] = []; const log = (s: string) => lines.push(s);
      const dry = await runImport(base, log);
      expect(dry.real).toBeUndefined(); expect(lines.join("\n")).toMatch(/DRY RUN: 2 would import/); expect(lines.join("\n")).toMatch(/nothing was imported/);
      expect((await root.call("GET", "/api/admin/licenses")).data.total).toBe(0);
      const real = await runImport({ ...base, yes: true }, log);
      expect(real.reconciliation.ok).toBe(true); expect(real.real.imported).toBe(2);
      expect((await root.call("GET", "/api/admin/licenses")).data.total).toBe(2);
      await expect(runImport({ ...base, backupRef: "" }, log)).rejects.toThrow(/backup-ref is required/);
      const again = await runImport({ ...base, yes: true }, log);
      expect(again.real.skipped_duplicate).toBe(2);
    } finally { server.close(); }
  });
});
