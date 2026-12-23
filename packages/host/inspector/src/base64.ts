/**
 * The bytes `base64` encodes. A plain loop: `Uint8Array.from(atob(text), character => character.charCodeAt(0))` calls
 * its function once a byte, which costs an exported page tens of milliseconds of its start for its megabytes of
 * packed parts.
 */
export function bytesFromBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}
