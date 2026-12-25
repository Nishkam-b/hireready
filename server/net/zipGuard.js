// A tiny DOCX can unpack to gigabytes ("zip bomb"). This unpacks each entry with a hard
// output limit, so the size is measured rather than trusted, before the file is parsed.
import zlib from 'node:zlib';

export function assertSafeZip(buf, maxTotal = 40 * 1024 * 1024, maxEntries = 2000) {
  const bad = () => Object.assign(new Error('That DOCX file is damaged or too large when unpacked.'), { status: 400 });
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw bad();
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16), total = 0;
  if (count > maxEntries) throw bad();
  try {
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) throw bad();
      const method = buf.readUInt16LE(p + 10), packed = buf.readUInt32LE(p + 20), at = buf.readUInt32LE(p + 42);
      const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
      const data = buf.subarray(start, start + packed);
      if (method === 0) total += data.length;
      else if (method === 8) total += zlib.inflateRawSync(data, { maxOutputLength: maxTotal - total + 1 }).length;
      else throw bad();
      if (total > maxTotal) throw bad();
      p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    }
  } catch { throw bad(); }
}
