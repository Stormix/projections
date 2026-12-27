// Limits of a staged graph transition's own work, each with what it bounds.

/**
 * The most trials a transition makes of keeping relationships between still cards on one course (`steadyRoutes`): all
 * of them at once, then, if that fails, one course at a time. Each reads every move anew, so a few bound the cost.
 */
export const steadyTrials = 3
/**
 * The most frames one such trial reads, to find a route moving along a kept course mid-move: the moves' ends, then each
 * sample across them, as the trial draws it and as the transition did. Where the cards and routes near the courses move
 * further than that reads closely enough, nothing is kept.
 */
export const steadyFrames = 64
