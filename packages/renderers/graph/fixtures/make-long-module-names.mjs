// Regenerates `long-module-names-before.json` and `-after.json`: a synthetic event bus of a dozen modules with long
// qualified names, dotted (`Storefront.Plugin.Recommendations.SearchAssistant`, a .NET assembly's) and hyphenated
// (`storefront-autoconfigure-integration-tests`, a Gradle project's), each holding a few consumers of shared events.
// With more than 40 components, a comparison collapses its unchanged modules into compact cards named for them, and
// the after revision adds a consumer to the module with the longest name, so its boundary and heading are drawn: the
// wrap-before-cut rule's cases for a compact card's label and a boundary's heading.
//
//   node renderers/graph/fixtures/make-long-module-names.mjs
import {writeFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

const modules = [
  'Storefront.Plugin.Recommendations.SearchAssistant',
  'Storefront.Plugin.DiscountRules.CustomerSegments',
  'Storefront.Plugin.ExternalAuth.OpenIdConnect',
  'Storefront.Plugin.Payments.SubscriptionBilling',
  'Storefront.Plugin.Shipping.FixedByWeightByTotal',
  'Storefront.Plugin.Widgets.CustomerReviewsCarousel',
  'Storefront.Services',
  'Storefront.Web',
  'storefront-autoconfigure-integration-tests',
  'storefront-configuration-metadata-annotation-processor',
  'storefront-docker-compose-service-connections',
  'storefront-actuator',
]
const events = ['OrderPlaced', 'OrderCancelled', 'CustomerRegistered', 'CustomerDeleted', 'ProductUpdated', 'CartItemAdded']

function revision(after) {
  const entities = []
  const relationships = []
  for (const event of events) entities.push({id: `event:${event}`, kind: 'event', label: `${event}Event`})
  for (const [index, module] of modules.entries()) {
    entities.push({id: `module:${module}`, kind: 'module', label: module})
    const consumers = ['EventConsumer', 'CacheConsumer', 'AuditConsumer', 'IndexConsumer']
    if (after && index === 0) consumers.push('RecommendationConsumer')
    for (const [at, consumer] of consumers.entries()) {
      const id = `consumer:${module}.${consumer}`
      entities.push({id, kind: 'consumer', label: consumer})
      relationships.push({id: `contains:module:${module}->${id}`, kind: 'contains', from: `module:${module}`, to: id})
      const event = events[(index + at) % events.length]
      relationships.push({id: `notifies:event:${event}->${id}`, kind: 'notifies', from: `event:${event}`, to: id})
    }
  }
  return {protocolVersion: 0, schema: 'architecture/v0', entities, relationships}
}

for (const [name, after] of [
  ['before', false],
  ['after', true],
]) {
  writeFileSync(path.join(here, `long-module-names-${name}.json`), `${JSON.stringify(revision(after), null, 2)}\n`)
}
