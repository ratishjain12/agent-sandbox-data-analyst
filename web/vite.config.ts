import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return { plugins: [react(), tailwindcss(), cloudflare(), securityHeaders(env)] };
});

/**
 * Emits a Cloudflare `_headers` file so static assets (the app itself) are served with a strict CSP.
 * Hosts come from web/.env, so no account-specific values are committed.
 */
function securityHeaders(env: Record<string, string>): Plugin {
  const region = env.VITE_REGION;
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    // Plotly and React set inline style attributes; scripts stay locked to our own origin.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // API (same origin), Cognito discovery/JWKS + token/revoke endpoints, and direct S3 uploads.
    `connect-src 'self' https://cognito-idp.${region}.amazonaws.com https://${env.VITE_COGNITO_DOMAIN} https://*.s3.${region}.amazonaws.com`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  return {
    name: "security-headers",
    generateBundle() {
      if (this.environment.name !== "client") return;
      if (!region || !env.VITE_COGNITO_DOMAIN) this.error("web/.env is missing: run scripts/configure_web.sh");
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: [
          "/*",
          `  Content-Security-Policy: ${csp}`,
          "  X-Content-Type-Options: nosniff",
          "  X-Frame-Options: DENY",
          // The sign-in redirect briefly carries an auth code in the URL; never leak it via Referer.
          "  Referrer-Policy: no-referrer",
          "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()",
          "",
        ].join("\n"),
      });
    },
  };
}
