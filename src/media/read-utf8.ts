import { open } from "node:fs/promises";
import { throwIfAborted } from "./process.js";

export class FileContentError extends Error {}

export async function readUtf8File(
  path: string,
  label: string,
  sizeLimit: number,
  signal?: AbortSignal,
): Promise<string> {
  const file = await open(path, "r");
  let outcome: { ok: true; text: string } | { ok: false; error: unknown };
  try {
    const info = await file.stat();
    if (!info.isFile())
      throw new Error(`${label} input must be a regular file`);
    if (info.size > sizeLimit)
      throw new FileContentError(`${label} file is too large`);
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(65536);
    let size = 0;
    while (true) {
      throwIfAborted(signal);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > sizeLimit)
        throw new FileContentError(`${label} file is too large`);
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    throwIfAborted(signal);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(chunks),
      );
    } catch (error) {
      throw new FileContentError(`${label} file must be valid UTF-8`, {
        cause: error,
      });
    }
    outcome = { ok: true, text };
  } catch (error) {
    outcome = { ok: false, error };
  }
  try {
    await file.close();
  } catch (error) {
    if (!outcome.ok) {
      throw new AggregateError(
        [outcome.error, error],
        `Reading and closing ${label.toLowerCase()} file failed`,
        { cause: error },
      );
    }
    throw error;
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.text;
}
