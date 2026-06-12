import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { S3_BUCKET, S3_REGION } from "../config";

let client: S3Client;

function getClient(): S3Client {
  if (!client) {
    client = new S3Client({ region: S3_REGION });
  }
  return client;
}

export async function uploadScreenshot(
  key: string,
  buf: Buffer,
): Promise<string> {
  await getClient().send(
    new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
      Body: buf,
      ContentType: "image/png",
    }),
  );

  return key;
}
