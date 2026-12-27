import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMediaAdapter } from "../media/media.js";
import { publishNewFile } from "../media/output.js";
import { createProcessRunner, throwIfAborted } from "../media/process.js";
import { readUtf8File } from "../media/read-utf8.js";
import {
  DEFAULT_MODEL_DIRECTORY,
  MODEL_FILES,
  MODEL_ID,
  MODEL_REVISION,
} from "../transcription/model.js";
import { localModelMetadata, type OllamaModel } from "../translation/ollama.js";
import {
  hasInvalidSubtitleCharacters,
  parseSrt,
  subtitleDurationMilliseconds,
} from "./srt.js";

const cacheVersion = 1;
const cacheSizeLimit = 8 * 1024 * 1024;
const cacheDirectory = resolve(".cache", "video-translator");

export interface CachedSubtitles {
  srt: string;
  durationMs: number;
  cueCount: number;
  warnings: string[];
}

async function fileDigest(path: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  const before = await stat(path);
  if (!before.isFile())
    throw new Error(`Cache input is not a regular file: ${path}`);
  const hash = createHash("sha256");
  const stream = createReadStream(path, { signal });
  for await (const chunk of stream) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Unexpected cache input data");
    hash.update(chunk);
  }
  throwIfAborted(signal);
  const after = await stat(path);
  if (
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ctimeMs !== after.ctimeMs
  ) {
    throw new Error(`Cache input changed while reading: ${path}`);
  }
  return hash.digest("hex");
}

async function fingerprint(
  input: string,
  model: OllamaModel,
  signal?: AbortSignal,
): Promise<string> {
  const require = createRequire(import.meta.url);
  const manifest = join(
    dirname(dirname(require.resolve("@huggingface/transformers"))),
    "package.json",
  );
  const run = createProcessRunner();
  const video = await fileDigest(input, signal);
  const whisperFiles: string[] = [];
  for (const file of MODEL_FILES) {
    whisperFiles.push(
      await fileDigest(
        join(DEFAULT_MODEL_DIRECTORY, ...file.split("/")),
        signal,
      ),
    );
  }
  const library = await fileDigest(manifest, signal);
  const lockfile = await fileDigest(
    fileURLToPath(new URL("../../package-lock.json", import.meta.url)),
    signal,
  );
  const extension = fileURLToPath(import.meta.url).endsWith(".ts")
    ? "ts"
    : "js";
  const algorithmFiles = [
    "cache",
    "generate",
    "segment",
    "srt",
    "quality",
    "../translation/benchmark",
    "../translation/ollama",
    "../translation/ollama-http",
    "../transcription/benchmark",
    "../transcription/whisper",
    "../transcription/model",
    "../media/media",
    "../media/process",
    "../media/read-utf8",
    "../media/wav",
  ];
  const algorithms: string[] = [];
  for (const file of algorithmFiles) {
    algorithms.push(
      await fileDigest(
        fileURLToPath(new URL(`${file}.${extension}`, import.meta.url)),
        signal,
      ),
    );
  }
  const ffmpeg = (await run("ffmpeg", ["-version"], signal)).stdout;
  const ffprobe = (await run("ffprobe", ["-version"], signal)).stdout;
  const translation = await localModelMetadata(model, signal);
  throwIfAborted(signal);
  return createHash("sha256")
    .update(
      JSON.stringify({
        cacheVersion,
        video,
        whisperFiles,
        whisperModel: MODEL_ID,
        whisperRevision: MODEL_REVISION,
        library,
        lockfile,
        algorithms,
        ffmpeg,
        ffprobe,
        node: process.version,
        model,
        translation,
      }),
    )
    .digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeCache(
  text: string,
  key: string,
  durationMs: number,
): CachedSubtitles {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error("Invalid subtitle cache JSON", { cause: error });
  }
  if (
    !isRecord(value) ||
    value.version !== cacheVersion ||
    value.key !== key ||
    typeof value.srt !== "string" ||
    typeof value.durationMs !== "number" ||
    !Number.isSafeInteger(value.durationMs) ||
    value.durationMs <= 0 ||
    value.durationMs > durationMs ||
    typeof value.cueCount !== "number" ||
    !Number.isSafeInteger(value.cueCount) ||
    value.cueCount <= 0 ||
    !Array.isArray(value.warnings) ||
    value.warnings.length > 10000 ||
    value.warnings.some(
      (warning: unknown) =>
        typeof warning !== "string" ||
        warning.length > 1000 ||
        /[\r\n]/u.test(warning) ||
        hasInvalidSubtitleCharacters(warning),
    )
  ) {
    throw new Error("Invalid subtitle cache content");
  }
  let cues;
  try {
    cues = parseSrt(value.srt, value.durationMs);
  } catch (error) {
    throw new Error("Invalid subtitle cache SRT", { cause: error });
  }
  if (cues.length !== value.cueCount)
    throw new Error("Invalid subtitle cache cue count");
  return {
    srt: value.srt,
    durationMs: value.durationMs,
    cueCount: value.cueCount,
    warnings: value.warnings,
  };
}

export async function createSubtitleCache(
  input: string,
  model: OllamaModel,
  signal?: AbortSignal,
  dependencies: {
    directory?: string;
    fingerprint?: typeof fingerprint;
    inspect?: (
      path: string,
      signal?: AbortSignal,
    ) => Promise<{ durationSeconds: number }>;
  } = {},
): Promise<{
  read(): Promise<CachedSubtitles | undefined>;
  write(value: CachedSubtitles): Promise<void>;
}> {
  const identify = dependencies.fingerprint ?? fingerprint;
  const directory = dependencies.directory ?? cacheDirectory;
  const key = await identify(input, model, signal);
  if (!/^[a-f0-9]{64}$/u.test(key))
    throw new Error("Invalid subtitle cache key");
  const path = join(directory, `${key}.json`);
  return {
    async read() {
      let text: string;
      try {
        text = await readUtf8File(path, "Cache", cacheSizeLimit, signal);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return undefined;
        throw error;
      }
      const metadata = await (
        dependencies.inspect ?? createMediaAdapter().inspectMedia
      )(input, signal);
      return decodeCache(
        text,
        key,
        subtitleDurationMilliseconds(metadata.durationSeconds),
      );
    },
    async write(value) {
      if ((await identify(input, model, signal)) !== key) {
        throw new Error(
          "Video or model changed during subtitle generation; cache was not written",
        );
      }
      const content = JSON.stringify({ version: cacheVersion, key, ...value });
      if (Buffer.byteLength(content, "utf8") > cacheSizeLimit)
        throw new Error("Subtitle cache entry is too large");
      decodeCache(content, key, value.durationMs);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await publishNewFile(
        path,
        "entry.json",
        async (_directory, temporaryFile) => {
          await writeFile(temporaryFile, content, {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
            signal,
          });
        },
        signal,
      );
    },
  };
}
