import { spawn } from "node:child_process";
import type { Readable } from "node:stream";

export interface ProcessResult {
  stdout: string;
  stderr: string;
}

export type ProcessRunner = (
  command: string,
  args: string[],
  signal?: AbortSignal,
  options?: { cwd?: string },
) => Promise<ProcessResult>;

interface RunningProcess {
  stdout: Readable;
  stderr: Readable;
  on(event: "error", listener: (error: Error) => void): this;
  on(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
  kill(): boolean;
}

export type ProcessSpawner = (
  command: string,
  args: string[],
  options: {
    shell: false;
    windowsHide: true;
    stdio: ["ignore", "pipe", "pipe"];
    cwd?: string;
  },
) => RunningProcess;

const outputLimit = 4 * 1024 * 1024;

export function abortError(): Error {
  const error = new Error("Media operation was cancelled");
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export function createProcessRunner(
  start: ProcessSpawner = spawn,
): ProcessRunner {
  return (command, args, signal, options) =>
    new Promise((resolve, reject) => {
      try {
        throwIfAborted(signal);
        const child = start(command, args, {
          shell: false,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let totalBytes = 0;
        let failure: Error | undefined;

        const stop = (error: Error): void => {
          if (!failure) {
            failure = error;
            child.kill();
          }
        };
        const onAbort = (): void => stop(abortError());
        const collect = (target: Buffer[], chunk: Buffer): void => {
          totalBytes += chunk.length;
          if (totalBytes > outputLimit) {
            stop(new Error(`${command} exceeded the process output limit`));
          } else {
            target.push(chunk);
          }
        };

        child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
        child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
        child.stdout.on("error", (error: Error) => stop(error));
        child.stderr.on("error", (error: Error) => stop(error));
        child.on("error", (error) => {
          failure ??= new Error(`Failed to start or run ${command}`, {
            cause: error,
          });
        });
        child.on("close", (code, processSignal) => {
          signal?.removeEventListener("abort", onAbort);
          const output = {
            stdout: Buffer.concat(stdout).toString("utf8"),
            stderr: Buffer.concat(stderr).toString("utf8"),
          };
          if (failure) {
            reject(failure);
          } else if (code !== 0) {
            reject(
              new Error(
                `${command} failed (${processSignal ?? `exit ${code}`}): ${output.stderr.trim()}`,
              ),
            );
          } else {
            resolve(output);
          }
        });
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
      } catch (error) {
        reject(error);
      }
    });
}
