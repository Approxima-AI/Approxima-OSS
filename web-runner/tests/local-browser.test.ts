import { describe, it, expect, afterEach } from "vitest";
import { LocalBrowser } from "../src/browser/local.js";

/**
 * Integration tests for LocalBrowser — the single-page browser driver
 * that runs a journey.
 */

let browser: LocalBrowser | null = null;

afterEach(async () => {
  if (browser) {
    await browser.terminate();
    browser = null;
  }
});

describe("LocalBrowser", () => {
  it("works as a BrowserDriver for journeys", async () => {
    browser = await LocalBrowser.create("https://example.com", { headless: true });

    const url = await browser.getPageUrl();
    expect(url).toContain("example.com");

    const buf = await browser.takeScreenshot();
    expect(buf.length).toBeGreaterThan(0);
  });
});
