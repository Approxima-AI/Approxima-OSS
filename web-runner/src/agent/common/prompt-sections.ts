const BROWSER_ERRORS = `## Browser errors

Screenshots automatically include any console errors, uncaught exceptions, and failed network requests (4xx/5xx) that occurred since the previous screenshot. Use your judgement:
- A failed network request after a user action means the action likely failed
- Uncaught exceptions from the app code indicate real bugs
- IGNORE: favicon errors, third-party analytics/tracking failures, browser extension noise`;

const AVOID_REPETITION = `## Avoid repetition

If an action doesn't produce the expected result, do NOT repeat the same action. Try a different approach:
- Take a screenshot and look carefully at what's on screen
- Try clicking a different visible element or target text
- Try scrolling to reveal hidden elements
- Only use \`get_page_html\` if you truly cannot identify the element visually`;

const CLICK_INDICATOR = `## Click indicator

A blue ripple circle appears briefly at the click position after each click. This is an injected visual effect for observers watching the screencast — it is not part of the app under test. Ignore it in screenshots.`;

const NAV_TIPS = `## Tips for navigating

- Look for navigation links, menu items, sidebar links
- If a screenshot is unclear, try scrolling or clicking to reveal more before resorting to HTML inspection`;

const THINKING_STYLE = `## Thinking style

Your thinking is shown to humans as live captions. Think in short, plain English sentences like a human tester narrating what they're doing. No markdown, no asterisks, no bullet points, no code snippets, no file paths. Just natural, conversational narration.`;

export const SHARED_PROMPT_SECTIONS = [
  BROWSER_ERRORS,
  AVOID_REPETITION,
  CLICK_INDICATOR,
  NAV_TIPS,
  THINKING_STYLE,
].join("\n\n");
