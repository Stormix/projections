import {drawnSinceSdk, sdkVersionMeta} from '@githubnext/projections-renderer-sdk/protocol'
import {sdkVersionLength} from '../constants.js'

/** A semver version: a release, with an optional prerelease and build (`0.12.1`, `0.12.1-dev.21c523a`). */
const semver = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u

/** How the SDK's client posts the `drawn` message, as a bundle's script holds it, minified or not. */
const drawnSender = /type\s*:\s*["']drawn["']/u

/**
 * The renderer SDK a renderer document carries (the probe's `sdk`): the version its bundle records, when it reads as
 * one (`readableSdkVersion`), else `null`; and whether a script of the renderer's own sends `drawn`, for a bundle
 * built before SDKs recorded their version.
 */
export interface RendererSdk {
  version: string | null
  sendsDrawn: boolean
}

/** `text` as an SDK version to trust and print: a semver version no longer than `sdkVersionLength`, else `null`. */
export function readableSdkVersion(text: unknown): string | null {
  const version = typeof text === 'string' ? text.trim() : ''
  return version.length <= sdkVersionLength && semver.test(version) ? version : null
}

/** Whether a readable SDK version (`readableSdkVersion`) came before `drawnSinceSdk`, by its release numbers. */
export function sdkBeforeDrawn(version: string): boolean {
  const release = (text: string) => {
    const [, major, minor, patch] = semver.exec(text) ?? []
    return [major, minor, patch].map(Number)
  }
  const [given, since] = [release(version), release(drawnSinceSdk)]
  const differs = given.findIndex((part, index) => part !== since[index])
  return differs >= 0 && (given[differs] ?? 0) < (since[differs] ?? 0)
}

/**
 * The check probe's own script, as it runs when the probe loads: a host inlines it in the renderer document, and its
 * own messages (`host-selected`'s `drawn`) aren't the renderer's.
 */
const probeScript: Element | null = typeof document === 'undefined' ? null : document.currentScript

/** The renderer SDK this document carries (`RendererSdk`), leaving `probe` out of the scripts read. */
export function rendererSdk(root: Pick<Document, 'querySelector' | 'querySelectorAll'> = document, probe = probeScript): RendererSdk {
  const recorded = root.querySelector<HTMLMetaElement>(`meta[name="${sdkVersionMeta}"]`)?.content
  const scripts = [...root.querySelectorAll('script:not([src])')].filter(script => script !== probe).map(script => script.textContent)
  return {version: readableSdkVersion(recorded), sendsDrawn: scripts.some(text => drawnSender.test(text))}
}
