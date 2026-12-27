// A kit renderer that words some of the kit's fixed words its own way (`MountOptions.messages`, the `pageMessages` its
// build defines), for messages.spec.ts, whose page hosts it in a frame: a table of its entities with their changes, and
// each entity's status badge.
import {createElement as h} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {rendererFragment} from '@githubnext/projections-renderer-sdk/protocol'
import {Badge, DataTable, mountRenderer, type DataTableColumn, type RendererProps} from '../src/react.js'
import type {KitMessageId} from '../src/index.js'
import '../react.css'

/** The renderer's words, which messages.spec.ts defines as it builds the page. */
declare const pageMessages: Partial<Record<KitMessageId, string>>

location.hash = rendererFragment('messages-page-channel-0001', 'null', 'light')

const columns: DataTableColumn<Entity>[] = [{id: 'name', label: 'Name', value: entity => entity.label}]

function View({model, comparing, diff, emphasis}: RendererProps) {
  return h(
    'div',
    null,
    h(DataTable<Entity>, {label: 'Packages', columns, rows: model.entities, comparing, diff, emphasis: row => emphasis(row)}),
    h(
      'ul',
      null,
      model.entities.map(row => h('li', {key: row.id, 'data-badge': row.id}, h(Badge, {status: row.status, emphasis: emphasis(row)}))),
    ),
  )
}

mountRenderer(View, {
  name: 'messages-page',
  capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']},
  messages: pageMessages,
})
