import { defineConfig } from "drizzle-kit";
import { config } from "dotenv";

// drizzle-kit runs outside the Worker, so load DATABASE_URL from the same
// .dev.vars file that `wrangler dev` uses (plain KEY=VALUE, dotenv-compatible).
config({ path: ".dev.vars" });

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
