import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {HaloText} from '../dist/react.js'

const texts = markup => [...markup.matchAll(/<text\b[^>]*>/gu)].map(match => match[0])

test("HaloText's halo is only drawn: focus, role, names and handlers stay on the letters", () => {
  const markup = renderToStaticMarkup(
    createElement(HaloText, {id: 'name', tabIndex: 0, role: 'button', 'aria-label': 'docs', onClick: () => undefined, x: 4}, 'docs'),
  )
  const [halo, ink] = texts(markup)
  assert.match(halo, /aria-hidden="true"/u)
  assert.doesNotMatch(halo, /tabindex|role=|aria-label|id=/u)
  assert.match(halo, /x="4"/u)
  assert.match(ink, /tabindex="0"/u)
  assert.match(ink, /role="button"/u)
  assert.match(ink, /aria-label="docs"/u)
  assert.match(ink, /id="name"/u)
})

test('HaloText fades its two passes as one, whether opacity is a prop or a style', () => {
  for (const props of [{opacity: 0.5}, {style: {opacity: 0.5, fontWeight: 600}}]) {
    const markup = renderToStaticMarkup(createElement(HaloText, props, 'docs'))
    assert.match(markup, /^<g [^>]*opacity[:=]"?0\.5/u, markup)
    for (const text of texts(markup)) assert.doesNotMatch(text, /opacity/u, markup)
  }
  assert.match(texts(renderToStaticMarkup(createElement(HaloText, {style: {fontWeight: 600}}, 'docs')))[0], /font-weight:600/u)
})

test("HaloText's halo copies its children drawn only, and the ref stays on the letters", () => {
  const ref = () => undefined
  // React 19 passes `ref` to a function component as a prop: it must reach the letters' element alone.
  const [haloText, inkText] = HaloText({ref, children: 'docs'}).props.children
  assert.equal(haloText.props.ref, undefined)
  assert.equal(inkText.props.ref, ref)
  const [haloSpan, inkSpan] = HaloText({children: createElement('tspan', {ref}, 'docs')}).props.children.map(
    pass => [pass.props.children].flat()[0],
  )
  assert.equal(haloSpan.props.ref ?? undefined, undefined, "a child's ref stays off the halo")
  assert.equal(inkSpan.props.ref, ref)
  const markup = renderToStaticMarkup(
    createElement(
      HaloText,
      null,
      createElement(
        'tspan',
        {id: 'part', tabIndex: 0, 'aria-label': 'docs folder', onClick: () => undefined},
        createElement('tspan', {tabIndex: 0}, 'docs'),
      ),
    ),
  )
  const [halo, ink] = markup.split('</text>')
  assert.doesNotMatch(halo, /tabindex|aria-label|id=/u, halo)
  assert.equal(halo.match(/<tspan/gu)?.length, 2, 'every span is still drawn')
  assert.equal(ink.match(/tabindex="0"/gu)?.length, 2, ink)
  assert.match(ink, /id="part"/u)
  assert.match(ink, /aria-label="docs folder"/u)
})

test("HaloText's halo copies a link without its destination, and a textPath with its path", () => {
  const markup = renderToStaticMarkup(
    createElement(HaloText, null, createElement('a', {href: '#docs'}, 'docs'), createElement('textPath', {href: '#arc'}, 'src')),
  )
  const [halo, ink] = markup.split('</text>')
  assert.doesNotMatch(halo, /<a [^>]*href/u, halo)
  assert.match(halo, /<textPath href="#arc"/u)
  assert.match(ink, /<a href="#docs"/u)
})
