import { runCli } from "./cli/help.js";

const result = runCli(process.argv.slice(2));
if (result.exitCode === 0) {
  process.stdout.write(result.output);
} else {
  process.stderr.write(result.output);
}
process.exitCode = result.exitCode;
