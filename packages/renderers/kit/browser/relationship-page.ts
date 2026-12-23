// The relationship page's script (relationships.spec.ts bundles it): a card in a `CardGrid` whose relationships are
// flags, added ones drawn on three lines (its name and type, its usage and its status; the second in a span) beside
// one-line ones; or (`showRoutes`) one whose relationships are HTTP routes (`HttpRoute`), as an API's endpoints.
import {createElement as h, Fragment} from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {BreakableText} from '../src/react/breakable.js'
import {ChangeStatus, Identifier} from '../src/react/components.js'
import {ValueChange} from '../src/react/diff-components.js'
import {HttpRoute} from '../src/react/http-route.js'
import {CardGrid, ContentView, EntityCard, Group, RelationshipItem, RelationshipList, Stack} from '../src/react/layout-components.js'
import {Code, Text} from '../src/react/type.js'
import '../react.css'

declare global {
  var showRelationships: (emphasis: number, changes?: boolean, renamed?: boolean, volatile?: boolean) => void
  var showRoutes: () => void
}

const container = document.getElementById('root')
if (!container) throw new Error('The page has no #root')
const root = createRoot(container)
globalThis.showRelationships = (emphasis, changes = false, renamed = false, volatile = false) => {
  const flag = (id: string, status: 'added' | 'removed', usage: string, as: 'div' | 'span' = 'div') =>
    h(RelationshipItem, {
      key: id,
      id,
      selected: false,
      onSelect: () => undefined,
      mark: {status},
      emphasis,
      children: h(Stack, {
        gap: 1,
        as,
        children: [
          h('span', {key: 'name'}, h(Code, {children: id}), ' ', h(Text, {variant: 'meta', as: 'span', children: 'stringArray'})),
          h(Text, {key: 'usage', variant: 'meta', children: usage}),
          h(ChangeStatus, {key: 'status', change: {status}, emphasis}),
        ],
      }),
    })
  const card = h(EntityCard, {
    id: 'review',
    label: 'review',
    kind: 'Command',
    selected: false,
    onSelect: () => undefined,
    change: {status: 'modified'},
    emphasis: 0,
    children: h(RelationshipList, {
      children: [
        h(RelationshipItem, {key: 'body', id: '--body', selected: false, onSelect: () => undefined, children: '--body string'}),
        flag('--attach', 'added', 'Attach an image or video file, in <file>#<image alt text> format'),
        // The same, its lines stacked in a span.
        flag('--label', 'added', 'Add a label to the pull request when it is created', 'span'),
        // A field whose type changed, its change on one line and stacked: its name, then the old and new types.
        ...(changes
          ? (['inline', 'stacked'] as const).map(layout =>
              h(RelationshipItem, {
                key: layout,
                id: `person-${layout}`,
                selected: false,
                onSelect: () => undefined,
                mark: {status: 'modified'},
                emphasis,
                children: [
                  'person: ',
                  h(ValueChange, {
                    key: 'type',
                    layout,
                    font: 'code',
                    before: 'AccountUser',
                    after: "Annotated[HumanAccountUser | BotAccountUser, Field(discriminator='is_bot')]",
                  }),
                ],
              }),
            )
          : []),
        // A field whose value changed, as text rather than pills: one line, its label trimmed to its capitals.
        ...(changes
          ? [
              h(RelationshipItem, {
                key: 'timeout',
                id: 'timeout',
                selected: false,
                onSelect: () => undefined,
                mark: {status: 'modified'},
                emphasis,
                children: ['timeout: ', h(ValueChange, {key: 'value', variant: 'text', before: '30s', after: '60s'})],
              }),
            ]
          : []),
        // Options in the code font, each its name and type in a span then its status, on one line, as a card's option
        // rows draw them: one added, one with its type changed.
        ...(changes
          ? (['added', 'modified'] as const).map(status =>
              h(RelationshipItem, {
                key: `option-${status}`,
                id: `option-${status}`,
                selected: false,
                onSelect: () => undefined,
                font: 'code',
                mark: {status},
                emphasis,
                changeText: status,
                children: [
                  h(
                    'span',
                    {key: 'name'},
                    h(BreakableText, {text: 'verification.typ', next: ': string'}),
                    status === 'modified'
                      ? h(ValueChange, {key: 'type', variant: 'text', font: 'code', before: ': string', after: ': string | undefined'})
                      : ': string',
                  ),
                  // Renamed too (`renamed`), its status is two parts, which wrap in the status's width.
                  // With `volatile`, a modified option's value varied beyond tolerance: its marker follows its word.
                  h(ChangeStatus, {
                    key: 'status',
                    change: {status, renamed, ...(volatile ? {varied: [{path: '/data/type', within: false}]} : {})},
                    emphasis,
                  }),
                ],
              }),
            )
          : []),
        // A transition in the code font: its kind as an identifier, then its target's label as plain text.
        ...(changes
          ? [
              h(RelationshipItem, {
                key: 'transition',
                id: 'transition',
                selected: false,
                onSelect: () => undefined,
                font: 'code',
                children: [h(Identifier, {key: 'kind', children: 'leaves'}), ' → ', 'AccountSession#authenticate_user'],
              }),
              // The same, its label in a fragment.
              h(RelationshipItem, {
                key: 'transition-fragment',
                id: 'transition-fragment',
                selected: false,
                onSelect: () => undefined,
                font: 'code',
                children: h(Fragment, null, h(Identifier, null, 'enters'), ' → AccountSession#deauthenticate_user'),
              }),
            ]
          : []),
        // Flags named by long identifiers, in the code font, in the narrow card.
        ...(changes
          ? ['--subscription', '--accept-cascading-deletion-of-private-forks'].map(name =>
              h(RelationshipItem, {
                key: name,
                id: name,
                selected: false,
                onSelect: () => undefined,
                children: [
                  h(Identifier, {key: 'name', children: name}),
                  ' ',
                  h(Text, {key: 'type', variant: 'meta', as: 'span', children: 'string'}),
                ],
              }),
            )
          : []),
        h(RelationshipItem, {
          key: 'web',
          id: '--web',
          selected: false,
          onSelect: () => undefined,
          mark: {status: 'removed'},
          emphasis,
          children: '--web bool',
        }),
      ],
    }),
  })
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', 'data-mode': 'comparison'},
        h(ContentView, {children: h(Group, {title: 'gh pr', children: h(CardGrid, {label: 'Commands', children: card})})}),
      ),
    )
  })
}

/**
 * An API's endpoints, each a `RelationshipItem` holding its `HttpRoute`, in a card in a `CardGrid`: paths longer than
 * the card, one added, one removed and one whose method changed, beside a short one that fits.
 */
globalThis.showRoutes = () => {
  const route = (method: string, path: string, change?: {status: 'added' | 'removed' | 'modified'; was?: string}) =>
    h(RelationshipItem, {
      key: `${method} ${path}`,
      id: `endpoint:${method} ${path}`,
      selected: false,
      onSelect: () => undefined,
      ...(change ? {mark: {status: change.status}, emphasis: 1} : {}),
      children: h(HttpRoute, {method, path, was: change?.was}),
    })
  const card = h(EntityCard, {
    id: 'media',
    label: 'MediaController',
    kind: 'Public',
    subtitle: '/api/media',
    selected: false,
    onSelect: () => undefined,
    children: h(RelationshipList, {
      children: [
        route('GET', '/api/media/docker/validate.txt'),
        route('GET', '/api/media/recipes/{recipe_id}/images/timeline/{timeline_event_id}/{file_name}'),
        route('POST', '/api/admin/debug/openai/{provider_id}', {status: 'added'}),
        route('DELETE', '/api/media/recipes/{recipe_id}/assets/{file_name}', {status: 'removed'}),
        route('PATCH', '/api/media/users/{user_id}/{file_name}/{timestamp}', {status: 'modified', was: 'PUT'}),
        route('POST|PUT', '/api/media/households/{household_id}/webhooks/{item_id}/test'),
      ],
    }),
  })
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', 'data-mode': 'comparison'},
        h(ContentView, {children: h(Group, {title: 'media', children: h(CardGrid, {label: 'Endpoints', children: card})})}),
      ),
    )
  })
}
