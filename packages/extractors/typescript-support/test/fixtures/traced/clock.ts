import {Context, Effect, Layer} from 'effect'

export class Clock extends Context.Tag('traced/Clock')<Clock, {readonly now: Effect.Effect<number>}>() {}

export const ClockLive = Layer.succeed(Clock, {now: Effect.sync(() => Date.now())})
