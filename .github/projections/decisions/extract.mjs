#!/usr/bin/env node
// Decisions: the repository's decision records (.decisions/, see its README.md), the records they supersede and link
// to, and the paths they govern, as one graph/v0 extraction that a pipeline of named stages draws (pipeline.mjs).
// rules.yaml holds the rules this extraction is judged by, and comparator.yaml says what a change to it means.
import {request, result} from '@githubnext/projections-sdk/extractor'
import {extract} from './pipeline.mjs'

result(await extract(request))
