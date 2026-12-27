import { benchmarkTranslation } from "../translation/benchmark.js";

const usage = `Usage: npm run benchmark:translation -- <video>

Transcribes local English audio and translates it to Bulgarian using local Ollama.
The Whisper model and local Ollama qwen3:4b model must be installed first.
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
    if (args.length !== 1 || !args[0] || args[0].startsWith("--")) {
      throw new Error(usage);
    }
    const result = await benchmarkTranslation(args[0], controller.signal);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
