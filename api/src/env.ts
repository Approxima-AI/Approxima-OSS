export type Env = {
  DATABASE_URL: string;
  ASSETS: Fetcher;
  WEB_RUNNER_URL: string;
  WEB_RUNNER_API_KEY: string;
  ENCRYPTION_KEY?: string;
  S3_BUCKET?: string;
  S3_REGION?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
};
