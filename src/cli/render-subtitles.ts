import { renderSubtitledVideo } from "../media/render.js";

const usage = `Usage: npm run subtitles:render -- <video> <file.srt> [--output <file.mp4>]

Burns validated UTF-8 SRT subtitles into a new local H.264/AAC MP4.
Existing output files are not overwritten.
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
    const [video, subtitles, option, output] = args;
    if (
      !video ||
      video.startsWith("--") ||
      !subtitles ||
      subtitles.startsWith("--") ||
      (args.length !== 2 &&
        (args.length !== 4 ||
          option !== "--output" ||
          !output ||
          output.startsWith("--")))
    ) {
      throw new Error(usage);
    }
    const result = await renderSubtitledVideo(
      video,
      subtitles,
      { outputPath: output },
      controller.signal,
      { onWarning: (warning) => console.error(`Warning: ${warning}`) },
    );
    process.stdout.write(`Wrote subtitled video to ${result.outputPath}\n`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
