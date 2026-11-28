// Static export: deployed to Cloudflare Pages. The Worker API is routed on the same origin (/api/*), so the HttpOnly session cookie
// and SameSite=Strict work without CORS. For local dev, `next dev` proxies /api to the local `wrangler dev` Worker.
const isDev = process.env.NODE_ENV !== "production";
const config = { output: isDev ? undefined : "export", trailingSlash: true, images: { unoptimized: true } };
if (isDev) config.rewrites = async () => [{ source: "/api/:path*", destination: "http://127.0.0.1:8787/api/:path*" }];
export default config;
