import type { ExploreCompletion, ExploreMissingTransition } from "../../../types";
import type { ToolDef } from "../../tools";

export const exploreCompleteTool: ToolDef = {
  schema: {
    name: "explore_complete",
    description: "Finish an explore run by reporting the discovered steps plus whether the goal was accomplished, blocked, or plateaued.",
    inputSchema: {
      type: "object" as const,
      properties: {
        outcome: {
          type: "string" as const,
          enum: ["accomplished", "blocked", "plateaued"],
          description: "Use accomplished when the goal was fully completed. Use blocked when the app or flow prevented progress. Use plateaued when more exploration is unlikely to find a better path.",
        },
        refined_steps: {
          type: "array" as const,
          items: { type: "string" as const },
          description: "The full sequence of specific, reproducible steps you discovered up to the best frontier you reached.",
        },
        reason: {
          type: "string" as const,
          description: "Short explanation of the outcome. For blocked or plateaued results, explain why you could not make the jump from the last reliable step to the goal.",
        },
        missing_transition: {
          type: "object" as const,
          properties: {
            from_step: { type: "string" as const, description: "The last reliable step you reached before progress stopped." },
            to_goal: { type: "string" as const, description: "The goal or next state you were trying to reach." },
            why_it_failed: { type: "string" as const, description: "Why the transition from the last reliable step to the goal failed." },
            evidence: {
              type: "array" as const,
              items: { type: "string" as const },
              description: "Optional concrete observations that support the failure diagnosis.",
            },
          },
          required: ["from_step", "to_goal", "why_it_failed"],
        },
      },
      required: ["outcome", "refined_steps", "reason"],
    },
  },
  async handle(input, toolCall, _driver, extra) {
    const raw = input as {
      outcome: ExploreCompletion["outcome"];
      refined_steps?: string | string[];
      reason?: string;
      missing_transition?: {
        from_step?: string;
        to_goal?: string;
        why_it_failed?: string;
        evidence?: string[];
      };
    };
    const refinement = typeof raw.refined_steps === "string" ? [raw.refined_steps] : raw.refined_steps;
    const refinedSteps = refinement?.filter((step): step is string => typeof step === "string" && step.trim().length > 0).map((step) => step.trim()) ?? [];
    const missingTransition = raw.missing_transition?.from_step && raw.missing_transition?.to_goal && raw.missing_transition?.why_it_failed
      ? {
          fromStep: raw.missing_transition.from_step,
          toGoal: raw.missing_transition.to_goal,
          whyItFailed: raw.missing_transition.why_it_failed,
          ...(raw.missing_transition.evidence?.length ? { evidence: raw.missing_transition.evidence } : {}),
        } satisfies ExploreMissingTransition
      : undefined;

    const completion: ExploreCompletion = {
      outcome: raw.outcome,
      refinedSteps,
      reason: typeof raw.reason === "string" && raw.reason.trim().length > 0 ? raw.reason.trim() : "Explore run completed without a reason",
      ...(missingTransition && { missingTransition }),
    };

    extra.exploreCompletion = completion;
    extra.refinedSteps = completion.refinedSteps;
    console.log(`[${extra.logTag}] explore_complete (${completion.outcome}, ${completion.refinedSteps.length} steps)`);
    return { isDone: true, result: { type: "tool_result" as const, toolCallId: toolCall.id, content: "Explore result recorded." } };
  },
};
