import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { throwIfAborted } from "../media/process.js";

export const MODEL_ID = "Xenova/whisper-tiny.en";
export const MODEL_REVISION = "79fb389fc764e7c395bd330e9531d9d32ada7049";
export const DEFAULT_MODEL_DIRECTORY = join("models", "whisper-tiny.en");

export const MODEL_FILES = [
  "config.json",
  "generation_config.json",
  "preprocessor_config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "onnx/encoder_model_quantized.onnx",
  "onnx/decoder_model_merged_quantized.onnx",
] as const;

export async function downloadWhisperModel(
  modelDirectory: string,
  options: {
    signal?: AbortSignal;
    fetchFile?: typeof fetch;
    onFile?: (file: string) => void;
  } = {},
): Promise<void> {
  throwIfAborted(options.signal);
  if (typeof modelDirectory !== "string" || modelDirectory.trim() === "") {
    throw new Error("A model directory is required");
  }
  const destination = resolve(modelDirectory);
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  try {
    await stat(destination);
    throw new Error(`Model destination already exists: ${destination}`);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    )) {
      throw error;
    }
  }
  const staging = await mkdtemp(join(parent, ".whisper-download-"));
  let failure: unknown;
  let failed = false;
  try {
    await mkdir(join(staging, "onnx"));
    for (const file of MODEL_FILES) {
      throwIfAborted(options.signal);
      options.onFile?.(file);
      const response = await (options.fetchFile ?? fetch)(
        `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${file}`,
        { signal: options.signal },
      );
      if (!response.ok || !response.body) {
        throw new Error(
          `Model download failed for ${file}: HTTP ${response.status}`,
        );
      }
      const destinationFile = join(staging, ...file.split("/"));
      await writeFile(destinationFile, response.body, {
        flag: "wx",
        signal: options.signal,
      });
      if ((await stat(destinationFile)).size === 0) {
        throw new Error(`Downloaded model file is empty: ${file}`);
      }
    }
    throwIfAborted(options.signal);
    await rename(staging, destination);
  } catch (error) {
    failure = error;
    failed = true;
  }
  if (failed) {
    try {
      await rm(staging, { recursive: true, force: false });
    } catch (error) {
      throw new AggregateError(
        [failure, error],
        "Model download failed and temporary directory cleanup failed",
        { cause: error },
      );
    }
    throw failure;
  }
}
