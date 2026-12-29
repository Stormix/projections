// The checks of what a renderer draws in its frame: legend, summary, layout, insets, opening, identifiers and status icons.
import type {Checks} from './support.js'
import {contentChecks} from './frame/content.js'
import {drawnChecks} from './frame/drawn.js'
import {insetChecks} from './frame/insets.js'
import {openingChecks} from './frame/opening.js'
import {opensAtStartChecks} from './frame/opens-at-start.js'
import {routeChecks} from './frame/routes.js'
import {summaryChecks} from './frame/summary.js'
import {statusRoomChecks} from './frame/status-room.js'
import {cardInsetChecks} from './frame/card-insets.js'
import {stageFrameChecks} from './frame/stage-frame.js'
import {footClearChecks} from './frame/foot-clear.js'
import {headerCountChecks} from './frame/header-counts.js'
import {scopeHiddenChecks} from './frame/scope-hidden.js'
import {scopeSwitchChecks} from './frame/scope-switch.js'
import {statusGlyphChecks} from './frame/status-glyphs.js'

export const frameChecks: Pick<
  Checks,
  | 'legend'
  | 'summary'
  | 'phone-overflow'
  | 'stage-overflow'
  | 'relationships'
  | 'content-top'
  | 'stage-insets'
  | 'stage-frame'
  | 'foot-clear'
  | 'opens-fitted'
  | 'opens-at-start'
  | 'identifiers'
  | 'extraction-status'
  | 'card-insets'
  | 'header-counts'
  | 'scope-hidden'
  | 'scope-switch'
  | 'link-routes'
  | 'drawn-reported'
  | 'link-craft'
  | 'link-shape'
  | 'status-glyphs'
> = {
  ...contentChecks,
  ...drawnChecks,
  ...insetChecks,
  ...summaryChecks,
  ...openingChecks,
  ...opensAtStartChecks,
  ...routeChecks,
  ...statusRoomChecks,
  ...cardInsetChecks,
  ...stageFrameChecks,
  ...footClearChecks,
  ...headerCountChecks,
  ...scopeHiddenChecks,
  ...scopeSwitchChecks,
  ...statusGlyphChecks,
}
