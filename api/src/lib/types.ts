/** Journey types. */
export const JOURNEY_TYPE = {
  JOURNEY: "journey",
  SKILL: "skill",
} as const;

export type JourneyType = (typeof JOURNEY_TYPE)[keyof typeof JOURNEY_TYPE];

/** Valid trigger sources for a run. */
export const TRIGGER_SOURCE = {
  DASHBOARD: "dashboard",
  EXPLORE: "explore",
  SCHEDULE: "schedule",
} as const;

export type TriggerSource = (typeof TRIGGER_SOURCE)[keyof typeof TRIGGER_SOURCE];
