const help = `Video Translator

Status: media adapter available; video processing via CLI is not implemented yet.

Usage: video-translator [--help]
`;

export function runCli(args: readonly string[]): {
  output: string;
  exitCode: number;
} {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) {
    return { output: help, exitCode: 0 };
  }

  return {
    output: `Unknown arguments. Use --help for usage.\n`,
    exitCode: 1,
  };
}
