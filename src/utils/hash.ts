export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const view = new Uint8Array(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', view)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}
