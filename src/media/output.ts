import { link, lstat, mkdtemp, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { throwIfAborted } from "./process.js";

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export async function assertNewOutput(path: string): Promise<void> {
  const parent = await stat(dirname(path));
  if (!parent.isDirectory())
    throw new Error("Output parent is not a directory");
  try {
    await lstat(path);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return;
    throw error;
  }
  throw new Error(`Output already exists: ${path}`);
}

export async function publishNewFile<T>(
  path: string,
  temporaryName: string,
  create: (directory: string, temporaryFile: string) => Promise<T>,
  signal?: AbortSignal,
  removeTempDirectory: (directory: string) => Promise<void> = (directory) =>
    rm(directory, { recursive: true, force: false }),
): Promise<T> {
  throwIfAborted(signal);
  const staging = await mkdtemp(join(dirname(path), ".video-translator-"));
  let outcome: { ok: true; value: T } | { ok: false; error: unknown };
  let published = false;
  try {
    const temporaryFile = join(staging, temporaryName);
    const value = await create(staging, temporaryFile);
    throwIfAborted(signal);
    try {
      await link(temporaryFile, path);
    } catch (error) {
      if (isErrorCode(error, "EEXIST")) {
        throw new Error(`Output already exists: ${path}`, { cause: error });
      }
      throw error;
    }
    published = true;
    outcome = { ok: true, value };
  } catch (error) {
    outcome = { ok: false, error };
  }
  try {
    await removeTempDirectory(staging);
  } catch (error) {
    if (!outcome.ok) {
      throw new AggregateError(
        [outcome.error, error],
        "Output creation and temporary-file cleanup failed",
        { cause: error },
      );
    }
    throw new Error(
      published
        ? `Output was written to ${path}, but temporary-file cleanup failed`
        : "Temporary-file cleanup failed",
      { cause: error },
    );
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
