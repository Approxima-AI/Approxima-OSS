import { runJourney as runJourney_v1 } from "./v1/index";

export { runJourney_v1 };

/** All available versions of the journey agent. */
export const journeyVersions = {
  v1: runJourney_v1,
};
