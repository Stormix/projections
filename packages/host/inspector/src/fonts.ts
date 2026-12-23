// The renderer SDK's fonts for the page that mounts the bundle: the default UI's type stacks (`ui.css`) start with them.
import sans from '@githubnext/projections-renderer-sdk/fonts/projector-sans.woff2?inline'
import mono from '@githubnext/projections-renderer-sdk/fonts/projector-mono.woff2?inline'
import {bytesFromBase64} from './base64.js'

/** The bundled fonts as `data:` URLs, which an exported page's renderer documents name by placeholder (`export/fonts.ts`). */
export const bundledFontUrls: readonly string[] = [sans, mono]

/**
 * Adds Projector Sans and Projector Mono to `document` from their bytes, rather than by the SDK's `fonts.css`: on a
 * machine with no fonts installed, Chrome fails a data-URL face declared in a linked stylesheet (`mount.css`) or one
 * added after the document was parsed, but loads a face made from its bytes. That needs no `font-src` either.
 */
export function addBundledFonts(document: Document): void {
  if (typeof FontFace === 'undefined') return
  for (const [family, url] of [
    ['Projector Sans', sans],
    ['Projector Mono', mono],
  ] as const) {
    const bytes = bytesFromBase64(url.slice(url.indexOf(',') + 1))
    document.fonts.add(new FontFace(family, bytes, {weight: '400 700', display: 'block'}))
  }
}
