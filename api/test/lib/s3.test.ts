import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createPresigner,
  presignRunLogs,
} from "../../src/lib/s3";
import type { Env } from "../../src/env";

describe("presignRunLogs", () => {
  const mockPresign = vi.fn(
    async (key: string) => `https://signed.example.com/${key}`
  );

  beforeEach(() => {
    mockPresign.mockClear();
  });

  it("presigns S3 keys", async () => {
    const logs = [{ screenshot: "runs/123/step-1.png" }];
    await presignRunLogs(logs, mockPresign);
    expect(logs[0].screenshot).toBe(
      "https://signed.example.com/runs/123/step-1.png"
    );
    expect(mockPresign).toHaveBeenCalledWith("runs/123/step-1.png");
  });

  it("does not re-presign URLs starting with https://", async () => {
    const logs = [{ screenshot: "https://already-signed.com/img.png" }];
    await presignRunLogs(logs, mockPresign);
    expect(logs[0].screenshot).toBe("https://already-signed.com/img.png");
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it("leaves entries without screenshot untouched", async () => {
    const logs = [{ action: "click", x: 100 }];
    await presignRunLogs(logs, mockPresign);
    expect(logs[0]).toEqual({ action: "click", x: 100 });
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it("skips entries where screenshot is number/null/undefined", async () => {
    const logs: unknown[] = [
      { screenshot: 42 },
      { screenshot: null },
      { screenshot: undefined },
    ];
    await presignRunLogs(logs, mockPresign);
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it("handles empty array", async () => {
    await presignRunLogs([], mockPresign);
    expect(mockPresign).not.toHaveBeenCalled();
  });

  it("catches per-entry errors and leaves the raw key in place", async () => {
    const flaky = vi.fn(async (key: string) => {
      if (key === "runs/bad/step-1.png") throw new Error("boom");
      return `https://signed.example.com/${key}`;
    });
    const logs = [
      { screenshot: "runs/bad/step-1.png" },
      { screenshot: "runs/good/step-1.png" },
    ];
    await expect(presignRunLogs(logs, flaky)).resolves.toBeUndefined();
    expect(logs[0].screenshot).toBe("runs/bad/step-1.png"); // untouched
    expect(logs[1].screenshot).toBe("https://signed.example.com/runs/good/step-1.png");
  });
});

describe("createPresigner", () => {
  it("returns null when S3_BUCKET is missing", () => {
    const env = {
      AWS_ACCESS_KEY_ID: "key",
      AWS_SECRET_ACCESS_KEY: "secret",
    } as unknown as Env;
    expect(createPresigner(env)).toBeNull();
  });

  it("returns null when AWS_ACCESS_KEY_ID is missing", () => {
    const env = {
      S3_BUCKET: "bucket",
      AWS_SECRET_ACCESS_KEY: "secret",
    } as unknown as Env;
    expect(createPresigner(env)).toBeNull();
  });

  it("returns null when AWS_SECRET_ACCESS_KEY is missing", () => {
    const env = {
      S3_BUCKET: "bucket",
      AWS_ACCESS_KEY_ID: "key",
    } as unknown as Env;
    expect(createPresigner(env)).toBeNull();
  });
});
