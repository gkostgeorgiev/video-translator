import { runCli } from "./cli/help.js";

const controller = new AbortController();
const cancel = (): void => {
  console.error("Cancelling; waiting for the current operation to stop...");
  controller.abort();
};
process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);

try {
  const result = await runCli(process.argv.slice(2), controller.signal);
  if (result.exitCode === 0) {
    process.stdout.write(result.output);
  } else {
    process.stderr.write(result.output);
  }
  process.exitCode = result.exitCode;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
