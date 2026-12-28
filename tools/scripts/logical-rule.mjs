// A lint rule for CSS logical properties in inline styles (.decisions/0094-css-logical-properties.md,
// docs/maintainers/linting.md#rules-of-our-own). Stylesheets are held to it by Stylelint (tools/scripts/check-styles.mjs);
// this rule holds the styles written in code to the same standard: a style's sides, insets, corners and alignment are
// flow-relative (`marginInlineStart`, `insetBlockStart`, `textAlign: 'start'`), as are its viewport units (`vb`, `vi`).
// Box sizes may stay `width` and `height`, and `overflowX` and `overflowY` stay, as in stylesheets.
//
// A style is an object literal written as one (tools/scripts/logical-contexts.mjs), an assignment to
// `element.style.<property>` or a call to `element.style.setProperty('<property>', …)`. Which properties, keywords and
// units are physical is tools/scripts/logical-properties.mjs.
//
// A layout engine's coordinates (a graph card's `left` and `top` on its canvas, a tooltip at the pointer) may stay
// physical, with a disable comment that says so.

import {
  camel,
  hasPhysicalValues,
  isMultiValue,
  logicalKeyword,
  physicalProperties,
  shorthands,
  text,
  unitPattern,
  units,
} from './logical-properties.mjs'
import {calls, isStyleMember, isStyleObject} from './logical-contexts.mjs'

/** A property's key as written: `marginLeft`, `'marginLeft'`; computed keys are skipped. */
function keyName(property) {
  if (property.computed) return undefined
  else if (property.key.type === 'Identifier') return property.key.name
  else if (typeof property.key.value === 'string') return property.key.value
  else return undefined
}

/** @type {import('eslint').Rule.RuleModule} */
const inlineStyles = {
  meta: {
    type: 'problem',
    docs: {description: 'Inline styles use CSS logical properties, as stylesheets do'},
    messages: {
      property:
        "`{{name}}` is physical: use `{{logical}}` (CSS logical properties, .decisions/0094-css-logical-properties.md). A layout engine's coordinates may stay, with a disable comment that says so.",
      value:
        "`{{name}}: '{{value}}'` is physical: use `'{{logical}}'` (CSS logical properties, .decisions/0094-css-logical-properties.md).",
      shorthand:
        '`{{name}}` with more than one value sets physical sides: use {{logical}} (CSS logical properties, .decisions/0094-css-logical-properties.md).',
      unit: '`{{unit}}` is physical: use `{{logical}}` (CSS logical properties, .decisions/0094-css-logical-properties.md).',
    },
    schema: [],
  },
  create(context) {
    const services = context.sourceCode.parserServices

    /** Reports what's physical about one property of a style, by its name and value. */
    function check(node, name, value) {
      const logical = physicalProperties.get(name)
      if (logical) {
        context.report({node, messageId: 'property', data: {name, logical}})
        return
      }
      const written = value && text(value)
      if (written === undefined) return
      const keyword = logicalKeyword(name, written.trim())
      if (keyword) context.report({node: value, messageId: 'value', data: {name, value: written.trim(), logical: keyword}})
      else if (shorthands.has(name) && isMultiValue(written)) {
        context.report({node: value, messageId: 'shorthand', data: {name, logical: shorthands.get(name)}})
      }
      const unit = unitPattern.exec(written)?.[1]
      if (unit) context.report({node: value, messageId: 'unit', data: {unit, logical: units[unit]}})
    }

    return {
      ObjectExpression(object) {
        const physical = object.properties.some(property => {
          if (property.type !== 'Property') return false
          const name = keyName(property)
          if (name === undefined) return false
          return (
            physicalProperties.has(name) || hasPhysicalValues(name) || shorthands.has(name) || unitPattern.test(text(property.value) ?? '')
          )
        })
        if (!physical || !isStyleObject(object, services)) return
        for (const property of object.properties) {
          if (property.type !== 'Property') continue
          const name = keyName(property)
          if (name !== undefined) check(property.key, name, property.value)
        }
      },
      AssignmentExpression(assignment) {
        const target = assignment.left
        if (target.type !== 'MemberExpression' || target.computed || !isStyleMember(target.object)) return
        check(target.property, target.property.name, assignment.right)
      },
      CallExpression(call) {
        if (!calls(call, 'setProperty') || !isStyleMember(call.callee.object)) return
        const [property, value] = call.arguments
        const name = property && text(property)
        if (name !== undefined && !name.startsWith('--')) check(property, camel(name), value)
      },
    }
  },
}

export const logicalPlugin = {rules: {'inline-styles': inlineStyles}}
