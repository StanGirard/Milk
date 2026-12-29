import { crc32 } from "node:zlib";

const maxBytes = 512 * 1024;
export const maxCoverEncoded = Math.ceil(maxBytes / 3) * 4;
const maxSide = 2048;

// Only project the two candidate assets. Keep one extra character to detect truncation.
export const coverFields = `left(r.assets->>'milk-cover.png', ${maxCoverEncoded + 1}) as png,
  left(r.assets->>'milk-cover.webp', ${maxCoverEncoded + 1}) as webp`;
// CASE avoids detoasting either asset for releases with checked metadata.
export const legacyCoverFields = `r.has_cover as checked,
  case when r.has_cover is null then left(r.assets->>'milk-cover.png', ${maxCoverEncoded + 1}) end as png,
  case when r.has_cover is null then left(r.assets->>'milk-cover.webp', ${maxCoverEncoded + 1}) end as webp`;
export type CoverFields = { png: string | null; webp: string | null };

function fits(width: number, height: number) {
  return width > 0 && height > 0 && width <= maxSide && height <= maxSide;
}

// Check static image containers without decompressing untrusted pixels on the server.
function png(data: Buffer) {
  if (data.length < 58 || data.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
      data.readUInt32BE(8) !== 13 || data.toString("latin1", 12, 16) !== "IHDR" ||
      !fits(data.readUInt32BE(16), data.readUInt32BE(20))) return false;
  let pixels = false;
  for (let offset = 8; offset + 12 <= data.length;) {
    const size = data.readUInt32BE(offset);
    const type = data.toString("latin1", offset + 4, offset + 8);
    const end = offset + 8 + size;
    if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end)) return false;
    if (type === "acTL" || (type === "IHDR" && offset !== 8)) return false;
    if (type === "IDAT" && size) pixels = true;
    if (type === "IEND") return pixels && size === 0 && end + 4 === data.length;
    offset = end + 4;
  }
  return false;
}

function webp(data: Buffer) {
  if (data.length < 26 || data.toString("latin1", 0, 4) !== "RIFF" ||
      data.readUInt32LE(4) !== data.length - 8 || data.toString("latin1", 8, 12) !== "WEBP") return false;
  let canvas: [number, number] | undefined;
  let pixels = false;
  for (let offset = 12; offset < data.length;) {
    if (offset + 8 > data.length) return false;
    const type = data.toString("latin1", offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > data.length || type === "ANIM" || type === "ANMF") return false;
    if (type === "VP8X") {
      if (start !== 20 || size !== 10 || (data[start] & 2)) return false;
      canvas = [data.readUIntLE(start + 4, 3) + 1, data.readUIntLE(start + 7, 3) + 1];
      if (!fits(...canvas)) return false;
      continue;
    }
    let width: number, height: number;
    if (type === "VP8L") {
      if (size <= 5 || data[start] !== 0x2f) return false;
      const bits = data.readUInt32LE(start + 1);
      if (bits >>> 29) return false;
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (type === "VP8 ") {
      if (size <= 10 || (data[start] & 1) || data.readUIntBE(start + 3, 3) !== 0x9d012a) return false;
      width = data.readUInt16LE(start + 6) & 0x3fff;
      height = data.readUInt16LE(start + 8) & 0x3fff;
    } else {
      if (!canvas) return false;
      continue;
    }
    if (pixels || !fits(width, height) || (canvas && (width !== canvas[0] || height !== canvas[1]))) return false;
    pixels = true;
  }
  return pixels;
}

export function cover(fields: CoverFields) {
  for (const format of ["png", "webp"] as const) {
    const encoded = fields[format];
    if (!encoded || encoded.length > maxCoverEncoded) continue;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length <= maxBytes && (format === "png" ? png(bytes) : webp(bytes))) {
      return { bytes, mime: "image/" + format };
    }
  }
}
