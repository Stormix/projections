import {rendererFragment} from '@githubnext/projections-renderer-sdk/protocol'
import {View, options} from '../../../cli/templates/renderer/src/view.js'
import {mountRenderer} from '../src/react.js'
import {motionRead, motionStart} from '../../testing/src/measure/motion.js'
import {settle} from '../../testing/src/measure/interaction.js'
import '../react.css'

declare global {
  var startScopeRecording: typeof motionStart
  var readScopeRecording: typeof motionRead
  var settleScope: typeof settle
}

location.hash = rendererFragment('scope-starter-channel', 'null', 'light')
globalThis.startScopeRecording = motionStart
globalThis.readScopeRecording = motionRead
globalThis.settleScope = settle
mountRenderer(View, {...options, name: 'scope-starter', capabilities: {changeHighlighting: 'supported', changesScope: true}})
