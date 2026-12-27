import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections-sdk/vite'
import {declaredNouns} from './src/nouns.js'

// `npm run build` writes dist/index.html, one self-contained page the host runs in a sandboxed frame, and
// dist/renderer.json. The definition's `renderer: {bundle}` selects it directly, so `handles` stays empty. The package
// installs nothing of its own: it builds with the repository root's dependencies.
export default defineConfig({
  ...rendererConfig({
    view: 'src/view.tsx',
    name: 'decisions',
    title: 'Decisions',
    handles: [],
    nouns: declaredNouns,
    comparisonModes: ['diff', 'side-by-side'],
    // Records name the records they supersede and link to on their cards, in words: no relationship is drawn.
    capabilities: {drawsRelationships: false},
  }),
  esbuild: {jsx: 'automatic'},
  // The SDK is the root install's link to packages/sdk: keep its node_modules path, so the build reads it as the
  // installed package it stands for (the style lint checks this renderer's CSS, not the kit's).
  resolve: {preserveSymlinks: true},
})
