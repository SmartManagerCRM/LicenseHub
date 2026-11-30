import { describe, expect, it } from "vitest";
import { serveStatic, type StaticFiles } from "../src/static";

const F: StaticFiles = {
  "index.html": ["text/html; charset=utf-8", "utf8", "<title>Hub</title>"],
  "login/index.html": ["text/html; charset=utf-8", "utf8", "<title>Login</title>"],
  "404.html": ["text/html; charset=utf-8", "utf8", "<title>Nope</title>"],
  "_next/static/a.js": ["text/javascript; charset=utf-8", "utf8", "console.log(1)"],
  "icon.png": ["image/png", "b64", btoa("\x89PNG\x00\x01")],
};
const get = (p: string, m = "GET") => serveStatic(F, m, p)!;

describe("embedded dashboard serving", () => {
  it("serves / and directory routes, with a redirect to the trailing-slash form", async () => {
    expect(await get("/").text()).toContain("Hub");
    expect(await get("/login/").text()).toContain("Login");
    const r = get("/login"); expect(r.status).toBe(308); expect(r.headers.get("location")).toBe("/login/");
  });
  it("hashed assets are immutable-cached; pages are not", () => {
    expect(get("/_next/static/a.js").headers.get("cache-control")).toContain("immutable");
    expect(get("/").headers.get("cache-control")).toBe("no-cache");
    expect(get("/_next/static/a.js").headers.get("content-type")).toContain("javascript");
  });
  it("binary files round-trip through base64", async () => {
    expect([...new Uint8Array(await get("/icon.png").arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1]);
  });
  it("unknown path = 404 page; traversal and bad encodings refused; non-GET and empty maps are not handled", () => {
    expect(get("/nope.js").status).toBe(404);
    expect(get("/../secret").status).toBe(400);
    expect(get("/%2e%2e/x").status).toBe(400);
    expect(get("/%E0%A4%A").status).toBe(400);
    expect(serveStatic(F, "POST", "/")).toBeNull();
    expect(serveStatic({}, "GET", "/")).toBeNull();
  });
  it("every response carries anti-framing and nosniff headers", () => {
    for (const p of ["/", "/login/", "/nope.js", "/icon.png"]) { const h = get(p).headers; expect(h.get("x-frame-options")).toBe("DENY"); expect(h.get("x-content-type-options")).toBe("nosniff"); }
  });
  it("HEAD returns headers and no body", async () => { const r = get("/", "HEAD"); expect(r.status).toBe(200); expect(await r.text()).toBe(""); });
});
