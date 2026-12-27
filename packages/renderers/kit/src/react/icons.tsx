import {useLayoutEffect, useMemo, useState} from 'react'
import {isVariantIconName, resolveIconVariant, type IconName, type IconVariant} from '@githubnext/projections-renderer-sdk/protocol'
import {resolvedLayersLimit} from '../constants/react.js'

/**
 * An icon from the host's icon vocabulary (the SDK's `iconNames`): a
 * `data-icon` element the SDK's `icons.css` draws as a mask of the theme token
 * `--projections-icon-<name>` in `currentColor`, 1em square. A drawn icon (the
 * SDK's `variantIconNames`) is drawn in `variant` (`filled`, `outline` or
 * `bare`; by default its own, `filled`); any other icon has one form. It is
 * hidden from assistive technology: always put the word it stands for beside it.
 */
export function Icon({name, variant, className}: {name: IconName; variant?: IconVariant; className?: string}) {
  return <span className={`pk-icon${className ? ` ${className}` : ''}`} data-icon={name} data-icon-variant={variant} aria-hidden="true" />
}

/** A computed `mask-image`'s layers, split at the commas between them (not those inside a `url()` or a string). */
function maskLayers(value: string): string[] {
  const layers: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let index = 0; index < value.length; index++) {
    const character = value.charAt(index)
    if (quote) {
      if (character === '\\') index++
      else if (character === quote) quote = ''
    } else if (character === '"' || character === "'") quote = character
    else if (character === '(') depth++
    else if (character === ')') depth--
    else if (character === ',' && depth === 0) {
      layers.push(value.slice(start, index))
      start = index + 1
    }
  }
  layers.push(value.slice(start))
  return layers
}

/** A mask layer's image URL, or '' for a layer that draws nothing (`none`, an empty gradient). */
function layerImage(layer: string): string {
  const trimmed = layer.trim()
  if (!trimmed.startsWith('url(') || !trimmed.endsWith(')')) return ''
  const inner = trimmed.slice('url('.length, -1).trim()
  const quote = inner.charAt(0)
  const quoted = (quote === '"' || quote === "'") && inner.endsWith(quote)
  return (quoted ? inner.slice(1, -1) : inner).replaceAll(/\\(.)/gu, '$1').trim()
}

/**
 * The image layers `icons.css` masks an icon with, resolved in the document, each in its place: its glyph, then its
 * variant's frame if it has one (a filled icon's disc or an outline icon's ring). A layer that draws nothing, such
 * as a token a host sets to `none`, is '', so the frame is never taken for the glyph.
 */
const resolvedLayers = new Map<string, string[]>()
function iconLayers(name: IconName, variant: IconVariant | undefined): string[] {
  if (typeof document === 'undefined' || !(document.body as HTMLElement | null)) return []
  // Tokens change only when the host's environment does, which rewrites the root's style.
  const key = `${name}\n${variant ?? ''}\n${document.documentElement.getAttribute('style') ?? ''}`
  const cached = resolvedLayers.get(key)
  if (cached) return cached
  const probe = document.createElement('span')
  probe.setAttribute('data-icon', name)
  if (variant) probe.setAttribute('data-icon-variant', variant)
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = 'position: absolute; width: 0; height: 0; overflow: hidden; visibility: hidden; pointer-events: none'
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const value = style.getPropertyValue('mask-image') || style.getPropertyValue('-webkit-mask-image')
  probe.remove()
  const layers = maskLayers(value).map(layerImage)
  if (resolvedLayers.size > resolvedLayersLimit) resolvedLayers.clear()
  resolvedLayers.set(key, layers)
  return layers
}

const svgImage = 'data:image/svg+xml,'
const nonScalingStroke = /vector-effect="non-scaling-stroke" stroke-width="([\d.]+)"/gu

/**
 * A glyph image drawn `size` units square in SVG: a stroke that keeps its width at any size (a bare glyph's straight
 * strokes, `bareIconValues`) given that width in the image's own units, as an SVG mask, which scales its content to the
 * box it masks, would otherwise draw it across the whole box.
 */
function strokesAt(href: string, size: number): string {
  if (!href.startsWith(svgImage)) return href
  const svg = decodeURIComponent(href.slice(svgImage.length))
  const box = /viewBox="([^"]+)"/u
    .exec(svg)?.[1]
    ?.trim()
    .split(/[\s,]+/u)[2]
  if (!box || !svg.includes('non-scaling-stroke')) return href
  const drawn = svg.replaceAll(nonScalingStroke, (_, width: string) => `stroke-width="${(Number(width) * Number(box)) / size}"`)
  return `${svgImage}${encodeURIComponent(drawn)}`
}

/**
 * A bare icon's square, as icons.css sets a bare icon's image in its box: the largest odd number of whole units that
 * fits, so its glyph's center is in the middle of a unit and its straight strokes (one unit wide in `bareIconValues`)
 * cover whole rows and columns of it. Set on whole units (`snap`), so those are a pixel's where a unit is a pixel; else
 * centered exactly in its box.
 */
function bareSquare(x: number, y: number, size: number, snap: boolean) {
  const odd = Math.floor((size - 1) / 2) * 2 + 1
  if (!snap) {
    const inset = (size - odd) / 2
    return {x: x + inset, y: y + inset, width: odd, height: odd}
  } else {
    const inset = Math.floor((size - odd) / 2)
    return {x: Math.round(x) + inset, y: Math.round(y) + inset, width: odd, height: odd}
  }
}

/**
 * An icon inside SVG: a `size` square whose top-left corner is at `x`, `y`,
 * drawn in the SVG's `color`. It is SVG throughout (a rect in `currentColor`
 * under an SVG mask of the icon's images, which the SDK's `icons.css`
 * resolves from the theme tokens), so it follows every transform the
 * drawing is under: CSS masks inside a `foreignObject` don't in WebKit. A
 * drawn icon is drawn in `variant` as `Icon` draws it: filled, its disc with the
 * glyph cut out; outline, the glyph in its ring; bare, the glyph alone.
 */
export function SvgIcon({
  name,
  variant,
  x,
  y,
  size,
  className,
  snap = true,
}: {
  name: IconName
  variant?: IconVariant
  x: number
  y: number
  size: number
  className?: string
  /**
   * Whether a bare icon's square is set on whole units, as `icons.css` sets one (the default), so its glyph's center
   * and straight strokes land on pixels where a unit is a pixel. That moves its glyph's center up to half a unit up and
   * left of its box's. `false` centers the same square exactly in its box, its glyph's center on the box's: for a
   * drawing at a scale or offset that doesn't keep units on pixels, such as an icon alone centered on a circle.
   */
  snap?: boolean
}) {
  const [layers, setLayers] = useState<string[]>([])
  // The tokens change only with the host's environment, which rewrites the root's style.
  const environment = typeof document === 'undefined' ? '' : (document.documentElement.getAttribute('style') ?? '')
  useLayoutEffect(() => {
    const resolved = iconLayers(name, variant)
    setLayers(current => (current.join('\n') === resolved.join('\n') ? current : resolved))
  }, [name, variant, environment])
  const [layer = '', frame = ''] = layers
  const drawn = resolveIconVariant(name, variant)
  const cut = drawn === 'filled' && frame !== ''
  // Definitions in the icon's own box units, so every icon of a name and variant (and a bare one's size) shares one id and
  // frames stay deterministic.
  // A drawn icon's bare glyph, as icons.css draws one; an icon of one form keeps its box, its glyph centered in it.
  const bare = isVariantIconName(name) && drawn === 'bare'
  const square = bare ? bareSquare(x, y, size, snap) : {x, y, width: size, height: size}
  // A bare glyph's straight strokes are drawn for its size (`strokesAt`), so its mask is one per size.
  const id = bare ? `pk-icon-${name}-${drawn}-${square.width}` : `pk-icon-${name}-${drawn}`
  const glyph = useMemo(() => strokesAt(layer, square.width), [layer, square.width])
  // Every layer is the icon's size, an outline glyph drawn smaller in its own image (the SDK's `outlineIconValues`).
  const image = (href: string, white: boolean) => (
    <image
      href={href}
      x={0}
      y={0}
      width={1}
      height={1}
      preserveAspectRatio="xMidYMid meet"
      {...(white ? {filter: 'url(#pk-icon-white)'} : {})}
    />
  )
  return (
    <g className={`pk-svg-icon${className ? ` ${className}` : ''}`} data-icon={name} data-icon-variant={variant} aria-hidden="true">
      {(glyph || frame) && (
        <>
          <defs>
            {/* Images are black shapes on transparent: white where the icon paints, black where a filled glyph cuts out. */}
            <filter id="pk-icon-white" x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0" />
            </filter>
            <mask id={id} maskUnits="objectBoundingBox" maskContentUnits="objectBoundingBox" x="0" y="0" width="1" height="1">
              {/* The frame; the glyph cut out of a filled icon's disc, else painted. */}
              {frame && image(frame, true)}
              {glyph && image(glyph, !cut)}
            </mask>
          </defs>
          <rect {...square} fill="currentColor" stroke="none" mask={`url(#${id})`} />
        </>
      )}
    </g>
  )
}
