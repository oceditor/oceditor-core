/** CRC32C（Castagnoli，多项式 0x1EDC6F41，反射实现）。协议 v2 可选帧校验。 */

const TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let crc = index
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1
    }
    table[index] = crc >>> 0
  }
  return table
})()

export function crc32c(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let index = 0; index < data.byteLength; index += 1) {
    crc = ((crc >>> 8) ^ (TABLE[(crc ^ (data[index] as number)) & 0xff] as number)) >>> 0
  }
  return (crc ^ 0xffffffff) >>> 0
}
