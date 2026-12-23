import '@githubnext/projections-renderer-kit/react.css'
import './styles.css'
import {zoomControls} from '@githubnext/projections-renderer-kit'
import {mountRenderer} from '@githubnext/projections-renderer-kit/react'
import {subjectLabel, subjectNoun, WorkflowView} from './view.js'
import {workflowFacts} from './summary.js'
import {accepts} from './accepts.js'
import {declaredNouns} from './declared-nouns.js'

mountRenderer(WorkflowView, {
  name: 'github-actions',
  accepts,
  // The Changes scope lays out only the changes and the ends of their changed needs and starts (the comparison's own
  // change context): a one-job change draws that job, not the whole workflow. A shown job's other needs are counted on
  // its card (`hiddenNeeds`); All draws every job.
  scope: {layout: 'subset'},
  capabilities: {changeHighlighting: 'supported', comparisonModes: ['side-by-side', 'diff']},
  controls: zoomControls,
  // The host's summary bar counts jobs, their needs and the jobs the trigger starts, and how many runs the matrices start.
  nouns: declaredNouns,
  facts: workflowFacts,
  // A revision without the workflow says it isn't added yet, or was removed, rather than that it declares no jobs.
  subjectNoun,
  subjectLabel,
})
