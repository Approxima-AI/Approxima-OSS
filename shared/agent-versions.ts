/** Agent type identifiers — one per versioned agent folder. */
export type AgentType = "journey" | "explore";

/** A version string like "v1", "v2", etc. */
export type AgentVersion = string;

/** Map of agent type → version overrides, passed in a run request. */
export type AgentVersionOverrides = Partial<Record<AgentType, AgentVersion>>;

/** Whether auto-shadow runs are enabled globally. */
export const AUTO_SHADOW_ENABLED = false;

/**
 * Production version for each agent type.
 * When a run request doesn't specify a version, these are used.
 */
export const PRODUCTION_VERSIONS: Record<AgentType, AgentVersion> = {
  journey: "v1",
  explore: "v1",
};

/**
 * Beta version for each agent type.
 * Used for auto-shadow runs that accompany every non-shadow run.
 */
export const BETA_VERSIONS: Record<AgentType, AgentVersion> = {
  journey: "v1",
  explore: "v1",
};

/**
 * All available versions per agent type.
 * Keep this in sync with the version folders under each agent directory.
 */
export const AVAILABLE_VERSIONS: Record<AgentType, AgentVersion[]> = {
  journey: ["v1"],
  explore: ["v1"],
};

/**
 * Resolve the version for an agent type, then look it up in the given versions map.
 * Throws if the resolved version doesn't exist in the map.
 */
export function resolveAgent<T>(
  agentType: AgentType,
  versionsMap: Record<string, T>,
  overrides?: AgentVersionOverrides,
): T {
  const version = overrides?.[agentType] ?? PRODUCTION_VERSIONS[agentType];
  const agent = versionsMap[version];
  if (!agent) {
    const available = Object.keys(versionsMap).join(", ");
    throw new Error(`Unknown ${agentType} agent version "${version}". Available: ${available}`);
  }
  return agent;
}
