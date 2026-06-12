import { AwsClient } from "aws4fetch";
import type { Env } from "../env";

const PRESIGN_EXPIRES = 43_200; // 12 hours

/**
 * Return true if a string is a presigned S3 URL (or any https URL), meaning it
 * should be treated as already-resolved and not re-signed. The previous check
 * looked for the `http` substring, which was too loose.
 */
function isResolvedUrl(value: string): boolean {
  return value.startsWith("https://");
}

export function createPresigner(env: Env) {
  if (!env.S3_BUCKET || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    return null;
  }

  const aws = new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    region: env.S3_REGION ?? "us-east-2",
    service: "s3",
  });

  const bucket = env.S3_BUCKET;
  const region = env.S3_REGION ?? "us-east-2";

  return async function presignScreenshot(key: string): Promise<string> {
    const url = new URL(`https://${bucket}.s3.${region}.amazonaws.com/${key}`);
    url.searchParams.set("X-Amz-Expires", String(PRESIGN_EXPIRES));
    const signed = await aws.sign(new Request(url), {
      aws: { signQuery: true },
    });
    return signed.url;
  };
}

/**
 * Presign all screenshot keys in a run's logs array. Mutates in place.
 * Per-entry errors are caught and logged — a single bad key must not take
 * down the whole `GET /api/runs/:id` response.
 */
export async function presignRunLogs(
  logs: unknown[],
  presign: (key: string) => Promise<string>,
): Promise<void> {
  await Promise.all(
    logs.map(async (entry) => {
      if (
        entry &&
        typeof entry === "object" &&
        "screenshot" in entry &&
        typeof (entry as Record<string, unknown>).screenshot === "string"
      ) {
        const rec = entry as Record<string, unknown>;
        const key = rec.screenshot as string;
        // Only presign S3 keys (not already-resolved https URLs)
        if (key && !isResolvedUrl(key)) {
          try {
            rec.screenshot = await presign(key);
          } catch (err) {
            console.error(`[presign] failed to sign ${key}:`, err);
            // Leave the raw key in place; frontend will hide non-https screenshots.
          }
        }
      }
    }),
  );
}

