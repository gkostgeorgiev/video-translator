import { benchmarkTranslation } from "../translation/benchmark.js";
import { DEFAULT_OLLAMA_MODEL, isOllamaModel } from "../translation/ollama.js";

const usage = `Usage: npm run benchmark:translation -- <video> [--model qwen3:4b|translategemma:4b]

Transcribes local English audio and translates it to Bulgarian using local Ollama.
The Whisper model and selected local Ollama model must be installed first.
The default translation model is ${DEFAULT_OLLAMA_MODEL}.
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
    if (
      (args.length !== 1 && args.length !== 3) ||
      !args[0] ||
      args[0].startsWith("--") ||
      (args.length === 3 && args[1] !== "--model")
    ) {
      throw new Error(usage);
    }
    const model = args[2] ?? DEFAULT_OLLAMA_MODEL;
    if (!isOllamaModel(model)) {
      throw new Error(`Unsupported translation model: ${model}\n${usage}`);
    }
    const result = await benchmarkTranslation(args[0], controller.signal, {
      model,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
