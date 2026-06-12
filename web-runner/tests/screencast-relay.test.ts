import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { ScreencastRelay } from "../src/screencast-relay.js";

/** Drain pending I/O so connection-reset errors surface inside the test, not after. */
async function drainIO(ms = 100): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** Wait for a condition with timeout. */
async function waitFor(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Creates a mock screencast server (simulates the browser's screencast side). */
function createMockScreencastServer(): Promise<{
  server: http.Server;
  wss: WebSocketServer;
  port: number;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const server = http.createServer();
    const wss = new WebSocketServer({ server, path: "/screencast" });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({
        server,
        wss,
        port: addr.port,
        close: () => new Promise<void>((r) => {
          wss.close();
          server.close(() => r());
        }),
      });
    });
  });
}

/** Helper to create a relay between two local WS endpoints. */
function setupRelay(sourcePort: number): Promise<{
  relay: ScreencastRelay;
  frontendClient: WebSocket;
  frontendMessages: Array<{ data: unknown; isBinary: boolean }>;
  pairServer: WebSocketServer;
}> {
  return new Promise((resolve) => {
    const pairServer = new WebSocketServer({ port: 0 });
    const pairPort = (pairServer.address() as { port: number }).port;

    const frontendMessages: Array<{ data: unknown; isBinary: boolean }> = [];
    const frontendClient = new WebSocket(`ws://127.0.0.1:${pairPort}`);
    frontendClient.on("message", (data, isBinary) => {
      frontendMessages.push({ data, isBinary });
    });
    // Absorb errors during teardown so they don't become uncaught exceptions
    frontendClient.on("error", () => {});

    pairServer.once("connection", (relayWs) => {
      const relay = new ScreencastRelay(relayWs, `127.0.0.1:${sourcePort}`);
      frontendClient.once("open", () => {
        resolve({ relay, frontendClient, frontendMessages, pairServer });
      });
      if (frontendClient.readyState === WebSocket.OPEN) {
        resolve({ relay, frontendClient, frontendMessages, pairServer });
      }
    });
  });
}

describe("ScreencastRelay", () => {
  let mockServer: Awaited<ReturnType<typeof createMockScreencastServer>>;

  beforeEach(async () => {
    mockServer = await createMockScreencastServer();
  });

  afterEach(async () => {
    // Close all connected clients cleanly before shutting down the server
    for (const client of mockServer.wss.clients) {
      client.close();
    }
    await drainIO();
    await mockServer.close();
  });

  it("relays text config and binary frames from source to frontend", async () => {
    // When the source gets a connection, send config then a binary frame
    mockServer.wss.on("connection", (ws) => {
      ws.send(JSON.stringify({ type: "config", width: 1280, height: 720 }));
      setTimeout(() => {
        ws.send(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { binary: true });
      }, 100);
    });

    const { relay, frontendClient, frontendMessages, pairServer } = await setupRelay(mockServer.port);
    relay.start();

    await waitFor(() => frontendMessages.length >= 2, 5000);

    // First message: config (text)
    expect(frontendMessages[0].isBinary).toBe(false);
    const config = JSON.parse(frontendMessages[0].data.toString());
    expect(config.type).toBe("config");
    expect(config.width).toBe(1280);

    // Second message: binary frame
    expect(frontendMessages[1].isBinary).toBe(true);
    const frame = Buffer.from(frontendMessages[1].data as ArrayBuffer);
    expect(frame[0]).toBe(0xff);
    expect(frame[1]).toBe(0xd8);

    // Close relay first (cleanly shuts down source WS), then close all WS clients, drain, then servers
    relay.close();
    frontendClient.close();
    for (const c of pairServer.clients) c.close();
    await drainIO();
    pairServer.close();
  });

  it("closes source connection when frontend disconnects", async () => {
    let sourceClientConnected = false;
    let sourceClientClosed = false;

    mockServer.wss.on("connection", (ws) => {
      sourceClientConnected = true;
      ws.on("close", () => {
        sourceClientClosed = true;
      });
      ws.send(JSON.stringify({ type: "config", width: 1280, height: 720 }));
    });

    const { relay, frontendClient, pairServer } = await setupRelay(mockServer.port);
    relay.start();

    await waitFor(() => sourceClientConnected, 3000);

    // Close frontend — should cascade close to source
    frontendClient.close();

    await waitFor(() => sourceClientClosed, 3000);
    expect(sourceClientClosed).toBe(true);

    relay.close();
    for (const c of pairServer.clients) c.close();
    await drainIO();
    pairServer.close();
  });
});
