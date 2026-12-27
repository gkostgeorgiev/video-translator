import { generateSubtitles } from "../subtitles/generate.js";
import { isOllamaModel, type OllamaModel } from "../translation/ollama.js";

const usage = `Usage: npm run subtitles:generate -- <video> [--output <file.srt>] [--model translategemma:4b|qwen3:4b] [--cache]

Transcribes local English speech and writes Bulgarian subtitles as UTF-8 SRT.
The default output is <video name>.bg.srt beside the input; existing files are not overwritten.
Split cue timings are estimates and must be reviewed.
--cache stores private subtitle results locally for reuse.
`;

const controller = new AbortController();
const cancel = (): void => {
  console.error("Cancelling; waiting for the current operation to stop...");
  controller.abort();
};
process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") {
    process.stdout.write(usage);
  } else {
    const video = args[0];
    if (!video || video.startsWith("--")) throw new Error(usage);
    let outputPath: string | undefined;
    let model: OllamaModel | undefined;
    let cache = false;
    for (let index = 1; index < args.length; index++) {
      const option = args[index];
      if (option === "--cache" && !cache) {
        cache = true;
        continue;
      }
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(usage);
      if (option === "--output" && outputPath === undefined) {
        outputPath = value;
      } else if (
        option === "--model" &&
        model === undefined &&
        isOllamaModel(value)
      ) {
        model = value;
      } else {
        throw new Error(usage);
      }
    }
    const result = await generateSubtitles(
      video,
      { outputPath, model, cache },
      controller.signal,
      {
        onStage: (stage) => {
          if (stage === "checking-cache")
            console.error("Checking the optional local subtitle cache...");
          if (stage === "cache-hit")
            console.error(
              "Reusing cached subtitles; transcription and translation were skipped.",
            );
        },
      },
    );
    process.stdout.write(
      `Wrote ${result.cueCount} subtitle cues to ${result.outputPath}\n`,
    );
    for (const warning of result.warnings) console.error(`Warning: ${warning}`);
    console.error(
      "Review subtitle text and timing against the original video.",
    );
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
