import type { BrowserDriver } from "../types";
import type { ToolCallBlock, ToolResultBlock, ToolSchema } from "./llm/types";

export interface ToolDef {
  schema: ToolSchema;
  handle: (input: Record<string, unknown>, toolCall: ToolCallBlock, driver: BrowserDriver, extra: ToolExtra) =>
    Promise<{ result: ToolResultBlock; isDone: boolean }>;
}

/** Extra context passed through to tool handlers — agents can attach whatever they need. */
export interface ToolExtra {
  runId?: string;
  logTag: string;
  lastScreenshotBuf: Buffer | null;
  viewportWidth?: number;
  viewportHeight?: number;
  /** Scrub secret values from transient text (captions, console logs). Identity if no secrets. */
  redact?: (s: string) => string;
  [key: string]: unknown;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Take a screenshot using the settle + capture logic and return content blocks. */
async function captureScreenshot(driver: BrowserDriver, extra: ToolExtra): Promise<
  [{ type: "text"; text: string }, { type: "image"; base64Data: string; mediaType: "image/png" }]
> {
  const buf = await driver.takeScreenshot();
  extra.lastScreenshotBuf = buf;
  const sizeKB = Math.round(buf.length / 1024);
  const url = await driver.getPageUrl();
  return [
    { type: "text", text: `Screenshot captured (${sizeKB}KB)\nURL: ${url}\nViewport: (0, 0) to (${extra.viewportWidth ?? 1280}, ${extra.viewportHeight ?? 720})` },
    { type: "image", base64Data: buf.toString("base64"), mediaType: "image/png" },
  ];
}

// ── Shared browser tools ────────────────────────────────────────────────────

export const screenshotTool: ToolDef = {
  schema: {
    name: "screenshot",
    description:
      "Take a screenshot of the current page. Returns the screenshot as an image. Use this to see the current state of the app.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  async handle(_input, toolCall, driver, extra) {
    const content = await captureScreenshot(driver, extra);
    console.log(`[${extra.logTag}] screenshot (${content[0].text})`);

    return {
      isDone: false,
      result: { type: "tool_result", toolCallId: toolCall.id, content },
    };
  },
};

export const getPageHtmlTool: ToolDef = {
  schema: {
    name: "get_page_html",
    description:
      "Get the HTML content of the page (scripts/styles/SVGs stripped, truncated to 15K chars). Optionally pass a CSS selector to scope to a specific element instead of the full body.",
    inputSchema: {
      type: "object" as const,
      properties: {
        selector: { type: "string", description: 'Optional CSS selector to scope the HTML extraction, e.g. "main", "#hero", ".navbar". Omit to get the full page body.' },
      },
    },
  },
  async handle(input, toolCall, driver, extra) {
    const selector = input.selector as string | undefined;
    console.log(`[${extra.logTag}] get_page_html${selector ? ` (${selector})` : ""}`);
    const html = await driver.getPageHtml(15_000, selector);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: html } };
  },
};

export const querySelectorTool: ToolDef = {
  schema: {
    name: "query_selector",
    description:
      'Query the DOM for elements matching a CSS selector. Returns each element\'s tag, text content, and all HTML attributes (href, class, id, aria-*, data-*, etc.). Use this to inspect links, buttons, inputs, or any element without reading the full page HTML. Examples: "a[href*=calendly]", "button", "nav a", "[data-testid=cta]".',
    inputSchema: {
      type: "object" as const,
      properties: {
        selector: { type: "string", description: "CSS selector to query." },
        limit: { type: "number", description: "Max elements to return (default 20)." },
      },
      required: ["selector"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const selector = input.selector as string;
    const limit = (input.limit as number) || 20;
    console.log(`[${extra.logTag}] query_selector "${selector}"`);
    const results = await driver.querySelector(selector, limit);
    if (results.length === 0) {
      return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: `No elements found for selector: ${selector}` } };
    }
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: JSON.stringify(results, null, 2) } };
  },
};

export const getPageUrlTool: ToolDef = {
  schema: {
    name: "get_page_url",
    description: "Get the current page URL.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  async handle(_input, toolCall, driver, extra) {
    const url = await driver.getPageUrl();
    console.log(`[${extra.logTag}] get_page_url -> ${url}`);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: url } };
  },
};

export const navigateTool: ToolDef = {
  schema: {
    name: "navigate",
    description: "Navigate the browser to a specific URL. Use this to go to a different page.",
    inputSchema: {
      type: "object" as const,
      properties: { url: { type: "string", description: "The URL to navigate to." } },
      required: ["url"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    console.log(`[${extra.logTag}] navigate -> ${input.url}`);
    await driver.navigate(input.url as string);
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: `Navigated to ${input.url}` }, ...screenshot] } };
  },
};

export const refreshTool: ToolDef = {
  schema: {
    name: "refresh",
    description: "Refresh the current page. Use this when the page is stuck, content hasn't loaded, or you need to retry after an error.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  async handle(_input, toolCall, driver, extra) {
    console.log(`[${extra.logTag}] refresh`);
    await driver.refresh();
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: "Page refreshed" }, ...screenshot] } };
  },
};

export const clickTool: ToolDef = {
  schema: {
    name: "click",
    description:
      "Click an element on the page by its visible text, the way a human would. Always provide the approximate x,y coordinates of the element from the screenshot — this is critical for choosing the right element when multiple share the same label (e.g. multiple 'Continue' buttons). Only use a CSS selector as a last resort when the text is ambiguous or absent.",
    inputSchema: {
      type: "object" as const,
      properties: {
        target: { type: "string", description: "The text content, aria label, or CSS selector of the element to click." },
        x: { type: "number", description: "Approximate x coordinate of the element in viewport pixels (from the screenshot)." },
        y: { type: "number", description: "Approximate y coordinate of the element in viewport pixels (from the screenshot)." },
      },
      required: ["target", "x", "y"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const coords = typeof input.x === "number" && typeof input.y === "number"
      ? { x: input.x as number, y: input.y as number }
      : undefined;
    console.log(`[${extra.logTag}] click "${input.target}"${coords ? ` at (${coords.x}, ${coords.y})` : ""}`);
    await driver.click(input.target as string, coords);
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: `Clicked "${input.target}"` }, ...screenshot] } };
  },
};

export const hoverTool: ToolDef = {
  schema: {
    name: "hover",
    description:
      "Hover over an element by its visible text to trigger hover effects, tooltips, or dropdown menus. Always provide the approximate x,y coordinates of the element from the screenshot. Only use a CSS selector as a last resort when the text is ambiguous or absent.",
    inputSchema: {
      type: "object" as const,
      properties: {
        target: { type: "string", description: "The text content, aria label, or CSS selector of the element to hover over." },
        x: { type: "number", description: "Approximate x coordinate of the element in viewport pixels (from the screenshot)." },
        y: { type: "number", description: "Approximate y coordinate of the element in viewport pixels (from the screenshot)." },
      },
      required: ["target", "x", "y"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const coords = typeof input.x === "number" && typeof input.y === "number"
      ? { x: input.x as number, y: input.y as number }
      : undefined;
    console.log(`[${extra.logTag}] hover "${input.target}"${coords ? ` at (${coords.x}, ${coords.y})` : ""}`);
    await driver.hover(input.target as string, coords);
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: `Hovered over "${input.target}"` }, ...screenshot] } };
  },
};

export const typeTool: ToolDef = {
  schema: {
    name: "type",
    description:
      "Type text into an input field by its visible label or placeholder text. Only use a CSS selector as a last resort when the label is ambiguous or absent.",
    inputSchema: {
      type: "object" as const,
      properties: {
        target: { type: "string", description: "The label, placeholder, or CSS selector of the input field." },
        text: { type: "string", description: "The text to type." },
      },
      required: ["target", "text"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const shownText = extra.redact ? extra.redact(input.text as string) : (input.text as string);
    console.log(`[${extra.logTag}] type "${shownText}" into "${input.target}"`);
    await driver.type(input.target as string, input.text as string);
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: `Typed "${input.text}" into "${input.target}"` }, ...screenshot] } };
  },
};

export const selectTool: ToolDef = {
  schema: {
    name: "select",
    description: "Select an option from a dropdown/select element by its visible label. Only use a CSS selector as a last resort when the label is ambiguous or absent.",
    inputSchema: {
      type: "object" as const,
      properties: {
        target: { type: "string", description: "The label or CSS selector of the select element." },
        value: { type: "string", description: "The value or text of the option to select." },
      },
      required: ["target", "value"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const shownValue = extra.redact ? extra.redact(input.value as string) : (input.value as string);
    console.log(`[${extra.logTag}] select "${shownValue}" in "${input.target}"`);
    await driver.select(input.target as string, input.value as string);
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: `Selected "${input.value}" in "${input.target}"` }, ...screenshot] } };
  },
};

export const scrollTool: ToolDef = {
  schema: {
    name: "scroll",
    description: "Scroll the page up or down.",
    inputSchema: {
      type: "object" as const,
      properties: {
        direction: { type: "string", enum: ["up", "down"], description: "Scroll direction." },
      },
      required: ["direction"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    console.log(`[${extra.logTag}] scroll ${input.direction}`);
    await driver.scroll(input.direction as "up" | "down");
    const screenshot = await captureScreenshot(driver, extra);
    return { isDone: false, result: { type: "tool_result", toolCallId: toolCall.id, content: [{ type: "text", text: `Scrolled ${input.direction}` }, ...screenshot] } };
  },
};

export const screenshotRegionTool: ToolDef = {
  schema: {
    name: "screenshot_region",
    description:
      "Take a zoomed-in 400x400 screenshot centered on a point. Use this after a full screenshot to inspect small details like icons, badges, or fine text. Provide the approximate (x, y) center of the area of interest based on the full screenshot's viewport coordinates (shown in the screenshot result).",
    inputSchema: {
      type: "object" as const,
      properties: {
        x: { type: "number", description: "X coordinate of the center point within the current viewport." },
        y: { type: "number", description: "Y coordinate of the center point within the current viewport." },
      },
      required: ["x", "y"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const x = input.x as number;
    const y = input.y as number;
    const buf = await driver.takeRegionScreenshot(x, y);
    extra.lastScreenshotBuf = buf;
    const sizeKB = Math.round(buf.length / 1024);

    console.log(`[${extra.logTag}] screenshot_region (${x}, ${y}) (${sizeKB}KB)`);

    return {
      isDone: false,
      result: {
        type: "tool_result",
        toolCallId: toolCall.id,
        content: [
          { type: "text", text: `Zoomed screenshot centered on (${x}, ${y}), 400x400 crop (${sizeKB}KB)` },
          { type: "image", base64Data: buf.toString("base64"), mediaType: "image/png" },
        ],
      },
    };
  },
};

export const waitTool: ToolDef = {
  schema: {
    name: "wait",
    description:
      "Wait for a specified number of seconds before continuing. Useful when a page is loading, an animation is playing, or you need to wait for async content to appear.",
    inputSchema: {
      type: "object" as const,
      properties: {
        seconds: { type: "number", description: "Number of seconds to wait (1-60)." },
      },
      required: ["seconds"],
    },
  },
  async handle(input, toolCall, _driver, extra) {
    const raw = input.seconds as number;
    const seconds = Math.max(1, Math.min(60, Math.round(raw)));
    console.log(`[${extra.logTag}] wait ${seconds}s`);
    await new Promise((r) => setTimeout(r, seconds * 1000));
    return {
      isDone: false,
      result: { type: "tool_result", toolCallId: toolCall.id, content: `Waited ${seconds} seconds` },
    };
  },
};

export const setViewportTool: ToolDef = {
  schema: {
    name: "set_viewport",
    description:
      'Switch the browser viewport to mobile (390x844, iPhone 14/15) for responsive testing, or back to desktop (1280x720). The browser starts in desktop mode by default.',
    inputSchema: {
      type: "object" as const,
      properties: {
        mode: {
          type: "string",
          enum: ["mobile", "desktop"],
          description: '"mobile" (390x844) or "desktop" (1280x720) to restore default.',
        },
      },
      required: ["mode"],
    },
  },
  async handle(input, toolCall, driver, extra) {
    const size = (input.mode as string) === "mobile"
      ? { width: 390, height: 844 }
      : { width: 1280, height: 720 };
    console.log(`[${extra.logTag}] set_viewport ${input.mode} (${size.width}x${size.height})`);
    await driver.setViewport(size.width, size.height);
    extra.viewportWidth = size.width;
    extra.viewportHeight = size.height;
    const screenshot = await captureScreenshot(driver, extra);
    return {
      isDone: false,
      result: {
        type: "tool_result",
        toolCallId: toolCall.id,
        content: [{ type: "text", text: `Viewport set to ${input.mode} (${size.width}x${size.height})` }, ...screenshot],
      },
    };
  },
};

/** All shared browser tools. Agents compose these with their mode-specific tools. */
export const BROWSER_TOOLS: ToolDef[] = [
  screenshotTool,
  screenshotRegionTool,
  getPageHtmlTool,
  querySelectorTool,
  getPageUrlTool,
  navigateTool,
  refreshTool,
  clickTool,
  hoverTool,
  typeTool,
  selectTool,
  scrollTool,
  setViewportTool,
  waitTool,
];

/** Build a tool map from an array of ToolDefs for fast lookup. */
export function buildToolMap(tools: ToolDef[]): Map<string, ToolDef> {
  return new Map(tools.map((t) => [t.schema.name, t]));
}
