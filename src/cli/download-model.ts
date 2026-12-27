import {
  DEFAULT_MODEL_DIRECTORY,
  downloadWhisperModel,
  MODEL_ID,
  MODEL_REVISION,
} from "../transcription/model.js";

const controller = new AbortController();
const cancel = (): void => controller.abort();
process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);

try {
  if (process.argv.length !== 2) {
    throw new Error("Usage: npm run model:download");
  }
  console.log(`Downloading ${MODEL_ID} at revision ${MODEL_REVISION}.`);
  await downloadWhisperModel(DEFAULT_MODEL_DIRECTORY, {
    signal: controller.signal,
    onFile: (file) => console.log(`Downloading ${file}...`),
  });
  console.log(`Model saved in ${DEFAULT_MODEL_DIRECTORY}.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
