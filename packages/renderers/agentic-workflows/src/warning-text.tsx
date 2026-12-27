// A warning's sentence as React: a modified warning's changed facts drawn as values that changed, old → new.
import {Prose, ValueChange} from '@githubnext/projections-renderer-kit/react'
import type {ReactNode} from 'react'
import {changedFacts, sentence, type Warning} from './warnings.js'
import {factText, factValue} from './wording.js'

/**
 * A warning's sentence. Given `was`, the same warning in the other revision, each fact that reads differently there
 * (a newer release) is a value that changed (`ValueChange`, old → new), and the words around it are drawn once.
 */
export function WarningText({warning, was}: {warning: Warning; was?: Warning | undefined}) {
  const changed = was ? changedFacts(warning, was) : new Set<string>()
  if (!was || !warning.parts || !changed.size) return <Prose>{sentence(warning)}</Prose>
  const nodes: ReactNode[] = []
  let words = ''
  const flush = () => {
    if (words) nodes.push(<Prose key={nodes.length}>{words}</Prose>)
    words = ''
  }
  for (const part of warning.parts) {
    if (typeof part === 'string') words += part
    else if (!changed.has(part.fact)) words += factText(part, warning.facts)
    else {
      flush()
      nodes.push(
        <ValueChange
          key={nodes.length}
          variant="text"
          layout="inline"
          font={part.font}
          before={factValue(part, was.facts)}
          after={factValue(part, warning.facts)}
        />,
      )
    }
  }
  flush()
  return <>{nodes}</>
}
