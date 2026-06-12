import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { chromium, type Browser, type BrowserContext, type Page, type CDPSession, type Locator } from "playwright";
import type { BrowserDriver } from "../types";
import { clampRegion } from "./region";

/** Max buffered bytes per client before we drop it (backpressure guard). */
const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MB

/** Click indicator init script injected into every page. */
const CLICK_INDICATOR_SCRIPT = () => {
  const style = document.createElement("style");
  style.textContent = `
    @keyframes click-ripple {
      0% { transform: scale(0.5); opacity: 0.7; }
      100% { transform: scale(2.5); opacity: 0; }
    }
    .click-indicator {
      position: fixed; pointer-events: none; z-index: 2147483647;
      width: 20px; height: 20px; border-radius: 50%;
      border: 2px solid rgba(59,130,246,0.8);
      background: rgba(59,130,246,0.15);
      animation: click-ripple 0.5s ease-out forwards;
      transform: translate(-50%, -50%);
    }
  `;
  document.addEventListener("DOMContentLoaded", () => document.head.appendChild(style), { once: true });
  if (document.head) document.head.appendChild(style);
  document.addEventListener("click", (e) => {
    const dot = document.createElement("div");
    dot.className = "click-indicator";
    dot.style.left = e.clientX + "px";
    dot.style.top = e.clientY + "px";
    document.body.appendChild(dot);
    setTimeout(() => dot.remove(), 500);
  }, true);
};

// ── Shared target resolution ────────────────────────────────────────────────

const ROLES = ["button", "link", "menuitem", "tab", "checkbox", "radio"] as const;

/**
 * Find all Playwright locators matching `target` (by role, text, then CSS selector).
 * Returns as soon as it finds matches in a priority tier.
 */
async function findMatchingLocators(page: Page, target: string): Promise<Locator[]> {
  // Tier 1: role-based
  for (const role of ROLES) {
    try {
      const loc = page.getByRole(role, { name: target });
      const count = await loc.count();
      if (count > 0) {
        const all: Locator[] = [];
        for (let i = 0; i < count; i++) all.push(loc.nth(i));
        return all;
      }
    } catch {}
  }
  // Tier 2: text-based
  try {
    const loc = page.getByText(target, { exact: false });
    const count = await loc.count();
    if (count > 0) {
      const all: Locator[] = [];
      for (let i = 0; i < count; i++) all.push(loc.nth(i));
      return all;
    }
  } catch {}
  // Tier 3: CSS selector fallback (single match)
  return [page.locator(target).first()];
}

/**
 * Pick the locator closest to the given (x, y) viewport coordinates.
 * Falls back to the first locator if bounding boxes can't be read.
 */
async function pickClosest(locators: Locator[], coords: { x: number; y: number }): Promise<Locator> {
  let best = locators[0];
  let bestDist = Infinity;
  for (const loc of locators) {
    try {
      const box = await loc.boundingBox();
      if (!box) continue;
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const dist = (cx - coords.x) ** 2 + (cy - coords.y) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = loc;
      }
    } catch {}
  }
  return best;
}

/**
 * Resolve a text/selector target to a single Playwright locator.
 * When coords are provided and multiple elements match, picks the closest one.
 */
async function resolveTarget(page: Page, target: string, coords?: { x: number; y: number }): Promise<Locator> {
  const locators = await findMatchingLocators(page, target);
  if (locators.length === 1 || !coords) return locators[0];
  return pickClosest(locators, coords);
}

// ── LocalBrowser ────────────────────────────────────────────────────────────
// Owns the browser process and context. Drives a single page for a journey run.

export class LocalBrowser implements BrowserDriver {
  private messageBuffer: string[] = [];
  private screencastServer: http.Server | null = null;
  private screencastWss: WebSocketServer | null = null;
  private cdpSession: CDPSession | null = null;
  private originUrl = "";
  private listenedPages = new WeakSet<Page>();

  private constructor(
    private browser: Browser,
    private context: BrowserContext,
    private page: Page,
  ) {
    this.attachPageListeners(page);

    // Auto-track new pages (e.g. target="_blank" links, window.open)
    context.on("page", (newPage) => {
      console.log("[local] New page opened, switching to it");
      this.attachPageListeners(newPage);
      this.page = newPage;
    });
  }

  private attachPageListeners(page: Page): void {
    if (this.listenedPages.has(page)) return;
    this.listenedPages.add(page);
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        this.messageBuffer.push(`[console.error] ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      this.messageBuffer.push(`[uncaught error] ${err.message}`);
    });
    page.on("response", (resp) => {
      if (resp.status() >= 400) {
        this.messageBuffer.push(`[network] ${resp.request().method()} ${resp.url()} → ${resp.status()}`);
      }
    });
    page.on("close", () => {
      if (this.page !== page) return; // not the active page, nothing to do
      const open = this.context.pages().filter((p) => !p.isClosed());
      if (open.length > 0) {
        const next = open[open.length - 1];
        console.log("[local] Active page closed, switching to surviving tab");
        this.page = next;
        this.attachPageListeners(next);
        this.messageBuffer.push(`⚠️ The previous page was closed or crashed. Switched to an open tab at: ${next.url()}`);
      }
      // If no pages survive, activePage() will handle it lazily (needs async to create a page).
    });
  }

  static async create(url: string, opts?: { slowMo?: number; headless?: boolean }): Promise<LocalBrowser> {
    const browser = await chromium.launch({
      headless: opts?.headless ?? true,
      slowMo: opts?.slowMo,
      handleSIGTERM: false,
      handleSIGINT: false,
      handleSIGHUP: false,
    });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await context.newPage();
      const instance = new LocalBrowser(browser, context, page);
      // Inject click indicator that shows a ripple circle on every click
      await page.addInitScript(CLICK_INDICATOR_SCRIPT);

      await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
      instance.originUrl = url;
      // Clear any errors from initial page load
      instance.messageBuffer.length = 0;
      console.log(`[local] Browser launched, navigated to ${url}`);
      return instance;
    } catch (err) {
      await browser.close().catch(() => {});
      throw err;
    }
  }

  /**
   * Start a CDP screencast server on a dynamic port.
   * Returns `127.0.0.1:<port>` — the screencast relay already handles localhost with ws://.
   */
  async startScreencast(): Promise<string> {
    const cdp = await this.context.newCDPSession(this.page);
    this.cdpSession = cdp;

    const wss = new WebSocketServer({ noServer: true });
    this.screencastWss = wss;

    cdp.on("Page.screencastFrame", async (params: { sessionId: number; data: string }) => {
      try {
        await cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId });
      } catch {}

      const frameBuffer = Buffer.from(params.data, "base64");

      for (const client of wss.clients) {
        if (client.readyState !== WebSocket.OPEN) continue;
        // Backpressure: drop frame if client can't keep up
        if (client.bufferedAmount > MAX_BUFFERED_AMOUNT) continue;
        try {
          client.send(frameBuffer, { binary: true });
        } catch {}
      }
    });

    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 50,
      maxWidth: 1280,
      maxHeight: 720,
      everyNthFrame: 2,
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(426);
      res.end("Upgrade required");
    });

    server.on("upgrade", (req, socket, head) => {
      if (req.url !== "/screencast") {
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    });

    wss.on("connection", (ws) => {
      const vp = this.page.viewportSize() || { width: 1280, height: 720 };
      ws.send(JSON.stringify({
        type: "config",
        width: vp.width,
        height: vp.height,
        format: "jpeg",
      }));
      console.log("[local] Screencast client connected, total:", wss.clients.size);

      ws.on("close", () => {
        console.log("[local] Screencast client disconnected, remaining:", wss.clients.size);
      });
      ws.on("error", () => {});
    });

    const port = await new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const p = typeof addr === "object" && addr ? addr.port : 0;
        resolve(p);
      });
    });

    this.screencastServer = server;
    console.log(`[local] Screencast server ready on port ${port}`);
    return `127.0.0.1:${port}`;
  }

  /**
   * Return the current live page, recovering if all pages were closed.
   * The common case (page alive) and the "switch to survivor" case are handled
   * synchronously by the close event listener — this only does async work when
   * every page is dead and we need to create a fresh one.
   */
  private async activePage(opts?: { skipNavigation?: boolean }): Promise<Page> {
    if (!this.page.isClosed()) return this.page;

    // All pages dead (close listener couldn't find a survivor) — create a fresh one.
    console.log(`[local] All pages closed, creating new page`);
    this.page = await this.context.newPage();
    this.attachPageListeners(this.page);
    if (!opts?.skipNavigation) {
      await this.page.goto(this.originUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
      this.messageBuffer.push(`⚠️ All pages were closed or crashed. Opened a new page and navigated back to ${this.originUrl}`);
    } else {
      this.messageBuffer.push(`⚠️ All pages were closed or crashed. Opened a new blank page.`);
    }
    return this.page;
  }

  async takeScreenshot(): Promise<Buffer> {
    const page = await this.activePage();
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    const buf = await page.screenshot({ fullPage: false });
    return Buffer.from(buf);
  }

  async getPageHtml(maxChars = 15_000, selector?: string): Promise<string> {
    const page = await this.activePage();
    const html = await page.evaluate((sel) => {
      const root = sel ? document.querySelector(sel) : document.body;
      if (!root) return null;
      const clone = root.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("script, style, noscript, svg").forEach((el) => el.remove());
      return clone.outerHTML;
    }, selector ?? null);
    if (html === null) throw new Error(`No element found for selector: ${selector}`);
    return html.substring(0, maxChars);
  }

  async querySelector(selector: string, limit = 20): Promise<{ tag: string; text: string; attrs: Record<string, string> }[]> {
    const page = await this.activePage();
    return page.evaluate(({ selector, limit }) => {
      const els = Array.from(document.querySelectorAll(selector)).slice(0, limit);
      return els.map((el) => {
        const attrs: Record<string, string> = {};
        for (let i = 0; i < el.attributes.length; i++) { const attr = el.attributes[i];
          attrs[attr.name] = attr.value;
        }
        return {
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || "").trim().substring(0, 200),
          attrs,
        };
      });
    }, { selector, limit });
  }

  async getPageUrl(): Promise<string> {
    const page = await this.activePage();
    return page.url();
  }

  async navigate(url: string): Promise<void> {
    const page = await this.activePage({ skipNavigation: true });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  }

  async refresh(): Promise<void> {
    const page = await this.activePage();
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  }

  async click(target: string, coords?: { x: number; y: number }): Promise<void> {
    const page = await this.activePage();
    const el = await resolveTarget(page, target, coords);
    await el.click({ timeout: 5000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  }

  async hover(target: string, coords?: { x: number; y: number }): Promise<void> {
    const page = await this.activePage();
    const el = await resolveTarget(page, target, coords);
    await el.hover({ timeout: 5000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  }

  async type(target: string, text: string): Promise<void> {
    const page = await this.activePage();
    let filled = false;
    try {
      const el = page.getByLabel(target);
      if ((await el.count()) > 0) {
        await el.first().fill(text, { timeout: 5000 });
        filled = true;
      }
    } catch {}
    if (!filled) {
      try {
        const el = page.getByPlaceholder(target);
        if ((await el.count()) > 0) {
          await el.first().fill(text, { timeout: 5000 });
          filled = true;
        }
      } catch {}
    }
    if (!filled) {
      await page.locator(target).first().fill(text, { timeout: 5000 });
    }
  }

  async select(target: string, value: string): Promise<void> {
    const page = await this.activePage();
    let selected = false;
    try {
      const el = page.getByLabel(target);
      if ((await el.count()) > 0) {
        await el.first().selectOption(value, { timeout: 5000 });
        selected = true;
      }
    } catch {}
    if (!selected) {
      await page.locator(target).first().selectOption(value, { timeout: 5000 });
    }
  }

  async scroll(direction: "up" | "down"): Promise<void> {
    const page = await this.activePage();
    const delta = direction === "down" ? 500 : -500;
    await page.mouse.wheel(0, delta);
    await new Promise((r) => setTimeout(r, 500));
  }

  async setViewport(width: number, height: number): Promise<void> {
    const page = await this.activePage();
    await page.setViewportSize({ width, height });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  }

  async takeRegionScreenshot(x: number, y: number): Promise<Buffer> {
    const page = await this.activePage();
    const vp = page.viewportSize() || { width: 1280, height: 720 };
    const clip = clampRegion(x, y, vp.width, vp.height);
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    const buf = await page.screenshot({ clip });
    return Buffer.from(buf);
  }

  async drainMessages(): Promise<string[]> {
    return this.messageBuffer.splice(0);
  }

  async terminate(): Promise<void> {
    if (this.cdpSession) {
      try { await this.cdpSession.send("Page.stopScreencast"); } catch {}
      try { await this.cdpSession.detach(); } catch {}
      this.cdpSession = null;
    }

    if (this.screencastWss) {
      for (const client of this.screencastWss.clients) {
        try { client.close(); } catch {}
      }
      this.screencastWss.close();
      this.screencastWss = null;
    }

    if (this.screencastServer) {
      this.screencastServer.close();
      this.screencastServer = null;
    }

    await this.browser.close();
  }
}
