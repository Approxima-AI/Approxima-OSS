import { Hono } from "hono";
import { Env } from "../../env";
import { badRequest } from "../../lib/errors";
import { RECORDING_SCRIPT } from "../../lib/recording-script";

const proxyRouter = new Hono<{ Bindings: Env }>();

/** Headers that should not be forwarded to the target site */
const STRIP_REQUEST_HEADERS = new Set([
  "host",
  "cookie",
  "authorization",
  "cf-connecting-ip",
  "cf-ray",
  "cf-visitor",
  "cf-worker",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-real-ip",
]);

/** Response headers that block iframe embedding */
const STRIP_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
]);

/**
 * Injects a <base> tag so relative URLs resolve against the original site,
 * and the recording script for step capture.
 */
class HeadInjector {
  constructor(private baseHref: string) {}
  element(el: Element) {
    // <base> makes the browser resolve all relative URLs (CSS, JS, images)
    // against the original site — no need to proxy sub-resources.
    el.prepend(`<base href="${this.baseHref}">`, { html: true });
  }
}

class ScriptInjector {
  element(el: Element) {
    el.prepend(`<script>${RECORDING_SCRIPT}</script>`, { html: true });
  }
}

/**
 * Rewrites <a> href attributes to go through the proxy so that clicking
 * links navigates within the iframe (instead of leaving the proxy).
 */
class LinkRewriter {
  constructor(
    private baseUrl: string,
    private proxyPrefix: string,
  ) {}

  element(el: Element) {
    const href = el.getAttribute("href");
    if (!href) return;
    // Skip anchors, javascript:, mailto:, tel:
    if (/^(#|javascript:|mailto:|tel:|data:)/.test(href.trim())) return;
    try {
      const resolved = new URL(href, this.baseUrl).href;
      el.setAttribute("href", this.proxyPrefix + encodeURIComponent(resolved));
    } catch {
      // leave as-is
    }
  }
}

/**
 * Rewrites <form> action attributes to go through the proxy.
 */
class FormRewriter {
  constructor(
    private baseUrl: string,
    private proxyPrefix: string,
  ) {}

  element(el: Element) {
    const action = el.getAttribute("action");
    if (!action) return;
    try {
      const resolved = new URL(action, this.baseUrl).href;
      el.setAttribute("action", this.proxyPrefix + encodeURIComponent(resolved));
    } catch {
      // leave as-is
    }
  }
}

// GET /api/proxy?url=<encoded-url>
proxyRouter.get("/", async (c) => {
  const targetUrl = c.req.query("url");
  if (!targetUrl) return badRequest(c, "Missing url parameter");

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return badRequest(c, "Invalid url parameter");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return badRequest(c, "Only http and https URLs are supported");
  }

  // Detect self-referencing requests (same domain as this worker).
  // Use the ASSETS binding to serve our own static pages directly,
  // avoiding the fetch-to-self loop that causes Cloudflare 522 errors.
  const selfHost = new URL(c.req.url).hostname;
  const isSelf = parsed.hostname === selfHost;

  let response: Response;

  if (isSelf) {
    // Serve our own pages via the ASSETS binding (static file fetcher)
    try {
      response = await c.env.ASSETS.fetch(new Request(targetUrl));
    } catch (err) {
      return c.json({ error: "Failed to fetch from ASSETS", details: String(err) }, 502);
    }
  } else {
    // Build forwarded headers for external sites
    const headers = new Headers();
    for (const [key, value] of c.req.raw.headers.entries()) {
      if (!STRIP_REQUEST_HEADERS.has(key.toLowerCase())) {
        headers.set(key, value);
      }
    }

    try {
      response = await fetch(targetUrl, {
        headers,
        redirect: "manual",
      });
    } catch (err) {
      return c.json({ error: "Failed to fetch target URL", details: String(err) }, 502);
    }
  }

  // Handle redirects — rewrite Location header through proxy
  const proxyBase = `${new URL(c.req.url).origin}/api/proxy?url=`;
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get("location");
    if (location) {
      try {
        const resolved = new URL(location, targetUrl).href;
        const responseHeaders = new Headers(response.headers);
        responseHeaders.set("location", proxyBase + encodeURIComponent(resolved));
        for (const h of STRIP_RESPONSE_HEADERS) responseHeaders.delete(h);
        return new Response(null, { status: response.status, headers: responseHeaders });
      } catch {
        // fall through
      }
    }
  }

  // Build response headers, stripping frame-blocking ones
  const responseHeaders = new Headers(response.headers);
  for (const h of STRIP_RESPONSE_HEADERS) responseHeaders.delete(h);

  const contentType = response.headers.get("content-type") || "";
  const isHtml = contentType.includes("text/html");

  if (!isHtml) {
    // Non-HTML: passthrough (CSS, JS, images fetch directly from origin via <base>)
    return new Response(response.body, {
      status: response.status,
      headers: responseHeaders,
    });
  }

  // HTML: inject <base> for sub-resource resolution + recording script.
  // Only rewrite <a> hrefs and <form> actions so navigation stays in the proxy.
  const baseHref = parsed.origin + "/";

  const rewriter = new HTMLRewriter()
    .on("head", new HeadInjector(baseHref))
    .on("a[href]", new LinkRewriter(targetUrl, proxyBase))
    .on("form[action]", new FormRewriter(targetUrl, proxyBase))
    .on("body", new ScriptInjector());

  const transformed = rewriter.transform(
    new Response(response.body, {
      status: response.status,
      headers: responseHeaders,
    }),
  );

  return transformed;
});

export default proxyRouter;
