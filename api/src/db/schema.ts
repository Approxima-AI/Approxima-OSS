import {
  pgTable,
  serial,
  text,
  integer,
  timestamp,
  jsonb,
  check,
  boolean,
  primaryKey,
  unique,
  date,
  doublePrecision,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { RUN_STATUS } from "../lib/constants";

export const apps = pgTable("apps", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  icon: text("icon"),
  url: text("url"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const journeys = pgTable("journeys", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  appId: text("app_id")
    .notNull()
    .references(() => apps.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  type: text("type").notNull().default("journey"),
  steps: jsonb("steps").notNull().$type<unknown[]>().default([]),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  retryCount: integer("retry_count").notNull().default(2),
  goal: text("goal"),
  draft: boolean("draft").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A single execution of a validation against an app.
 *
 * If a run fails with an infra error it may be retried, creating a *new*
 * run row with a higher `attempt` number for the same journey.
 */
export const journeyRuns = pgTable(
  "journey_runs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    journeyId: text("journey_id")
      .references(() => journeys.id, { onDelete: "cascade" }),
    appId: text("app_id")
      .references(() => apps.id, { onDelete: "cascade" }),
    status: text("status").notNull().default(RUN_STATUS.PENDING),
    logs: jsonb("logs").notNull().$type<unknown[]>().default([]),
    sessionId: text("session_id"),
    sessionManagerUrl: text("session_manager_url"),
    attempt: integer("attempt").notNull().default(1),
    cost: text("cost"),
    statusDetail: text("status_detail"),
    triggerSource: text("trigger_source"),
    osName: text("os_name"),
    osVersion: text("os_version"),
    deviceName: text("device_name"),
    agentVersions: jsonb("agent_versions").$type<Record<string, string>>(),
    shadow: boolean("shadow").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    timeoutAt: timestamp("timeout_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "status_check",
      sql`${table.status} IN ('queued', 'pending', 'running', 'passed', 'failed', 'stopped', 'error', 'timeout')`
    ),
    check(
      "trigger_source_check",
      sql`${table.triggerSource} IS NULL OR ${table.triggerSource} IN ('dashboard', 'schedule', 'explore')`
    ),
  ]
);

export const suites = pgTable("suites", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  appId: text("app_id")
    .notNull()
    .references(() => apps.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  schedule: text("schedule"),
  lastScheduledAt: timestamp("last_scheduled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const suiteJourneys = pgTable(
  "suite_journeys",
  {
    suiteId: text("suite_id")
      .notNull()
      .references(() => suites.id, { onDelete: "cascade" }),
    journeyId: text("journey_id")
      .notNull()
      .references(() => journeys.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.suiteId, table.journeyId] })]
);

export const appVariables = pgTable(
  "app_variables",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    value: text("value").notNull(),
    isSecret: boolean("is_secret").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [unique().on(table.appId, table.name)]
);

export const dailyCosts = pgTable("daily_costs", {
  id: serial("id").primaryKey(),
  date: date("date").notNull().unique(),
  totalCost: doublePrecision("total_cost").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const journeySuggestions = pgTable("journey_suggestions", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  journeyId: text("journey_id")
    .notNull()
    .references(() => journeys.id, { onDelete: "cascade" }),
  runId: text("run_id").references(() => journeyRuns.id, {
    onDelete: "set null",
  }),
  suggestedSteps: jsonb("suggested_steps").notNull().$type<string[]>(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
});
