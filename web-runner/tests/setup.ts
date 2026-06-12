// Test environment — set required env vars before any app modules are imported.
// Load via: --import ./tests/setup.ts
process.env.API_KEY ??= "test-key";
process.env.CALLBACK_URL ??= "http://localhost:9999/callback";
process.env.S3_BUCKET ??= "fake";
process.env.ANTHROPIC_API_KEY ??= "fake";
process.env.GEMINI_API_KEY ??= "fake";
process.env.LLM_PROVIDER ??= "gemini";
