// Minimal ZIP reader (stored + deflate) for .gdtf files and venue scans (MatterPak),
// using the platform's DecompressionStream. ZIP64 (archives or entries over 4 GB /
// 65 535 files) is read too. Works in modern browsers, Electron and Node 18+.

import { tr } from './i18n.js';

/** @returns Map(fileName -> async () => Uint8Array) */
export function readZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(tr('Fișierul nu este o arhivă validă (ZIP/GDTF)'));
  let count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const u64 = (at) => Number(view.getBigUint64(at, true));
  // ZIP64: the locator sits right before the classic end record and points to the 64-bit one.
  if ((count === 0xffff || p === 0xffffffff) && eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50) {
    const rec = u64(eocd - 20 + 8);
    if (view.getUint32(rec, true) === 0x06064b50) {
      count = u64(rec + 32);
      p = u64(rec + 48);
    }
  }
  const files = new Map();
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    let compSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    let localOffset = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      // ZIP64 extra field (id 1): only the values that are 0xFFFFFFFF above, in this order.
      for (let e = p + 46 + nameLen; e + 4 <= p + 46 + nameLen + extraLen;) {
        const id = view.getUint16(e, true);
        const len = view.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (size === 0xffffffff) q += 8;
          if (compSize === 0xffffffff) { compSize = u64(q); q += 8; }
          if (localOffset === 0xffffffff) localOffset = u64(q);
          break;
        }
        e += 4 + len;
      }
    }
    p += 46 + nameLen + extraLen + commentLen;
    files.set(name, async () => {
      const lnameLen = view.getUint16(localOffset + 26, true);
      const lextraLen = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + lnameLen + lextraLen;
      const data = bytes.subarray(start, start + compSize);
      if (method === 0) return data.slice();
      if (method !== 8) throw new Error(tr('Compresie ZIP nesuportată ({method})', { method }));
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    });
  }
  return files;
}

export async function readZipText(buffer, fileName) {
  const files = readZip(buffer);
  const key = [...files.keys()].find((k) => k.toLowerCase() === fileName.toLowerCase());
  if (!key) throw new Error(tr('Lipsește {file} din arhivă', { file: fileName }));
  return new TextDecoder().decode(await files.get(key)());
}

const FIXTURE_EXT = /\.(d4|gdtf|qxf|json)$/i;

/** Fixture files inside a downloaded .zip: [{ name, bytes }]. */
export async function fixtureFilesInZip(buffer) {
  const out = [];
  for (const [name, get] of readZip(buffer)) {
    if (!FIXTURE_EXT.test(name) || /(^|\/)(__MACOSX|\.)/.test(name)) continue;
    out.push({ name: name.split('/').pop(), bytes: await get() });
  }
  return out;
}
