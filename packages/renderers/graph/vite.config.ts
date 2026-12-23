import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections-renderer-sdk/vite'
import {accepts} from './src/accepts.js'
import {declaredNouns, dependencyRelationshipNouns} from './src/declared-nouns.js'

export default defineConfig({
  ...rendererConfig({
    entry: 'src/main.tsx',
    name: 'graph',
    accepts,
    title: 'Graph',
    // The manifest names every kind the built-ins draw; at run time only the dependency graph says a dependency
    // manager's relationship words (`dependencyNouns`), and the others count those kinds as written.
    nouns: {...declaredNouns, ...dependencyRelationshipNouns},
    handles: ['graph', 'graph-horizontal', 'dag', 'architecture', 'infrastructure', 'dependencies'],
    comparisonModes: ['side-by-side', 'animated', 'swipe', 'diff'],
  }),
  esbuild: {jsx: 'automatic'},
})
