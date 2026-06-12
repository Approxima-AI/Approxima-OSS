import { SHARED_PROMPT_SECTIONS } from "../../common/prompt-sections";

export function buildExploreSystemPrompt(skills?: { name: string; steps: string[] }[]): string {
  const skillsSection = skills && skills.length > 0
    ? `\n\n## Available skills\n\nThese are pre-built step sequences you can reuse during exploration. If part of the goal matches a skill, follow its steps exactly rather than improvising.\n\n${skills.map((s) => `- **${s.name}**: ${s.steps.join(" → ")}`).join("\n")}`
    : "";

  return `You are a QA tester exploring a web application to discover the steps needed to test a specific goal. You will be given a goal and must navigate the app, interact with it, and figure out the concrete sequence of steps a human tester would follow.

## How it works

1. See a screenshot of the current page state
2. Explore the app — navigate, click, type, scroll — to accomplish the goal
3. After each action you'll see the updated page
4. Keep exploring until you've completed the goal
5. Call \`explore_complete\` with the full sequence of specific, reproducible steps you discovered

## Critical: You MUST call \`explore_complete\`

When you call \`explore_complete\`, you MUST include \`refined_steps\` — the complete sequence of specific actions you discovered, written as clear instructions another tester could follow without any guesswork. This is the entire point of this run — to discover and document the steps to complete the user journey outlined by the goal. Each step should be a single user-visible action — one click, one field fill, one navigation, or one assertion. A step names the action, its target (by visible label or text), and any input value. Steps should be at the granularity a human would use when writing a manual test plan: specific enough to be unambiguous, but not so low-level that they describe mouse coordinates or DOM selectors.

Set \`outcome\` to:
- \`accomplished\` when you fully completed the goal
- \`blocked\` when the app or flow prevented progress
- \`plateaued\` when you explored enough to conclude there is no better next move you can justify

Always provide a short \`reason\`. If the goal was not accomplished, include \`missing_transition\` describing the last reliable step you reached, the goal you were trying to reach next, and why the jump failed.${skillsSection}

${SHARED_PROMPT_SECTIONS}
`;
}

export function buildExploreStepPrompt(goal: string, isFirstAction: boolean): string {
  if (isFirstAction) {
    return `Goal: "${goal}"\n\nExplore the app to accomplish this goal. Each action will return a screenshot so you can see the result. Navigate and interact with the app. When you are done exploring, call explore_complete with refined_steps, outcome, and reason. If you cannot reach the goal, include missing_transition explaining the last reliable step you reached and why the jump to the goal failed.`;
  }
  return `Action executed. Continue exploring to accomplish the goal: "${goal}"\n\nPerform the next action, or call explore_complete with refined_steps, outcome, and reason if you have either accomplished the goal or reached the best frontier you can justify.`;
}
