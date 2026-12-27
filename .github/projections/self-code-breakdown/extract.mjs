#!/usr/bin/env node
// Code breakdown: the open-source project's lines, as product, test or other code, per area (each Cargo crate and npm
// package the root manifests declare, and the directories beside them), by language, and how far each product line
// is verified: proved by Verus, mutation-checked, property-tested or neither. One graph/v0 extraction: an `area` entity
// per area, the classification rules in its metadata (constants.mjs). The project's totals are the areas' sum, which
// the renderer adds up rather than the extraction recording them twice.
//
// Everything is read from the revision's files, never by running anything, so any revision extracts, built or not.
// Deterministic: files are listed as the runner lists them, and output is sorted.
import {readFileSync, statSync} from 'node:fs'
import path from 'node:path'
import {request, result} from '@githubnext/projections-sdk/extractor'
import {breakdown} from './breakdown.mjs'

const repo = request.root
const read = file => {
  try {
    return readFileSync(path.join(repo, file), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR') return undefined
    throw error
  }
}
const size = file => {
  try {
    return statSync(path.join(repo, file)).size
  } catch {
    return 0
  }
}

result({schema: 'graph/v0', relationships: [], ...breakdown({files: request.files(), read, size})})
