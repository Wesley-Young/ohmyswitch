import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { constants, zstdDecompress } from 'node:zlib';

const decompress = promisify(zstdDecompress);

const zstdMagic = 0xfd2fb528;
const skippableMagicMask = 0xfffffff0;
const skippableMagicBase = 0x184d2a50;

/** DSH appends a standard Zstandard frame per batch. Walk RFC 8878 block lengths, independent of payload bytes. */
function nextFrame(bytes: Buffer, start: number): { end: number; skippable: boolean } | undefined {
  if (bytes.length - start < 4) return undefined;
  const magic = bytes.readUInt32LE(start);
  if ((magic & skippableMagicMask) === skippableMagicBase) {
    if (bytes.length - start < 8) return undefined;
    const end = start + 8 + bytes.readUInt32LE(start + 4);
    return end <= bytes.length ? { end, skippable: true } : undefined;
  }
  if (magic !== zstdMagic) throw new Error('Invalid DSH frame magic');
  if (bytes.length - start < 5) return undefined;
  const header = bytes.readUInt8(start + 4);
  if ((header & 0x18) !== 0) throw new Error('Invalid DSH frame descriptor');
  const singleSegment = (header & 0x20) !== 0;
  const sizeFlag = header >>> 6;
  const sizeBytes = sizeFlag === 0 ? Number(singleSegment) : 1 << sizeFlag;
  const dictionaryFlag = header & 3;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  let offset = start + 5 + Number(!singleSegment) + dictionaryBytes + sizeBytes;
  while (offset + 3 <= bytes.length) {
    const block = bytes.readUIntLE(offset, 3);
    const kind = (block >>> 1) & 3;
    if (kind === 3) throw new Error('Invalid DSH block type');
    // Run-length blocks encode their entire decoded span with a single byte.
    offset += 3 + (kind === 1 ? 1 : block >>> 3);
    if (offset > bytes.length) return undefined;
    if (block & 1) {
      const end = offset + (header & 4 ? 4 : 0);
      return end <= bytes.length ? { end, skippable: false } : undefined;
    }
  }
  return undefined;
}

/** Node 24 can silently stop at the first concatenated frame. Give the native decoder exactly one at a time. */
export async function* readSessionFrames(path: string): AsyncGenerator<Buffer> {
  const bytes = await readFile(path);
  let offset = 0;
  while (offset < bytes.length) {
    const frame = nextFrame(bytes, offset);
    if (!frame) {
      // A live writer may still be appending the last frame. Only complete JSONL records are recoverable.
      const tail = await decompress(bytes.subarray(offset), { finishFlush: constants.ZSTD_e_flush });
      yield tail.subarray(0, tail.lastIndexOf(10) + 1);
      return;
    }
    if (!frame.skippable) yield await decompress(bytes.subarray(offset, frame.end));
    offset = frame.end;
  }
}
