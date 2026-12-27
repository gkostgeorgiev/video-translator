import { open, type FileHandle } from "node:fs/promises";
import { throwIfAborted } from "./process.js";

export const SAMPLE_RATE = 16000;

interface WavData {
  offset: number;
  size: number;
}

async function findWavData(file: FileHandle): Promise<WavData[]> {
  const info = await file.stat();
  const header = Buffer.alloc(12);
  if (
    !info.isFile() ||
    (await file.read(header, 0, header.length, 0)).bytesRead !== 12 ||
    header.toString("ascii", 0, 4) !== "RIFF" ||
    header.toString("ascii", 8, 12) !== "WAVE" ||
    header.readUInt32LE(4) + 8 !== info.size
  ) {
    throw new Error("Extracted audio is not a valid WAV file");
  }

  let position = 12;
  let validFormat = false;
  const data: WavData[] = [];
  while (position + 8 <= info.size) {
    const chunk = Buffer.alloc(8);
    if ((await file.read(chunk, 0, 8, position)).bytesRead !== 8) break;
    const size = chunk.readUInt32LE(4);
    const next = position + 8 + size + (size % 2);
    if (next > info.size) throw new Error("Invalid WAV chunk size");
    const name = chunk.toString("ascii", 0, 4);
    if (name === "fmt ") {
      const format = Buffer.alloc(16);
      if (
        size < 16 ||
        (await file.read(format, 0, 16, position + 8)).bytesRead !== 16 ||
        format.readUInt16LE(0) !== 1 ||
        format.readUInt16LE(2) !== 1 ||
        format.readUInt32LE(4) !== SAMPLE_RATE ||
        format.readUInt32LE(8) !== SAMPLE_RATE * 2 ||
        format.readUInt16LE(12) !== 2 ||
        format.readUInt16LE(14) !== 16
      ) {
        throw new Error("Extracted WAV has an unexpected audio format");
      }
      validFormat = true;
    } else if (name === "data" && size >= 2 && size % 2 === 0) {
      data.push({ offset: position + 8, size });
    }
    position = next;
  }
  if (!validFormat || data.length === 0 || position !== info.size) {
    throw new Error("Extracted WAV is missing valid audio data");
  }
  return data;
}

export async function validateWav(path: string): Promise<void> {
  const file = await open(path, "r");
  try {
    await findWavData(file);
  } finally {
    await file.close();
  }
}

export async function readWavSamples(
  path: string,
  signal?: AbortSignal,
): Promise<Float32Array> {
  throwIfAborted(signal);
  const file = await open(path, "r");
  try {
    const chunks = await findWavData(file);
    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.size, 0);
    const samples = new Float32Array(totalBytes / 2);
    const buffer = Buffer.alloc(Math.min(totalBytes, 65536));
    let sampleOffset = 0;
    for (const chunk of chunks) {
      let bytesRead = 0;
      while (bytesRead < chunk.size) {
        throwIfAborted(signal);
        const length = Math.min(buffer.length, chunk.size - bytesRead);
        const result = await file.read(
          buffer,
          0,
          length,
          chunk.offset + bytesRead,
        );
        if (result.bytesRead !== length) {
          throw new Error("Unable to read complete WAV audio data");
        }
        for (let i = 0; i < length; i += 2) {
          samples[sampleOffset++] = buffer.readInt16LE(i) / 32768;
        }
        bytesRead += length;
      }
    }
    return samples;
  } finally {
    await file.close();
  }
}
