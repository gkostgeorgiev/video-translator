import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { benchmarkTranscription } from "../transcription/benchmark.js";

const usage = `Usage: npm run benchmark:transcription -- <video> [--reference <utf8-text-file>]

Transcribes local English audio on the CPU and prints the transcript and metrics.
The model must first be downloaded with npm run model:download.
`;

const controller = new AbortController();
const cancel = (): void => {
  console.error(
    "Cancelling; waiting for the current model operation to finish...",
  );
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
      (args.length === 3 &&
        (args[1] !== "--reference" || !args[2] || args[2].startsWith("--")))
    ) {
      throw new Error(usage);
    }
    const reference =
      args[2] === undefined
        ? undefined
        : await readFile(resolve(args[2]), "utf8");
    const result = await benchmarkTranscription(
      args[0],
      reference,
      controller.signal,
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
