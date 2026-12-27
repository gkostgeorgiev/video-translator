import { createInterface, type Interface } from "node:readline/promises";
import { createMediaAdapter } from "../media/media.js";
import { abortError, throwIfAborted } from "../media/process.js";
import { FileContentError } from "../media/read-utf8.js";
import { readSubtitles } from "../media/render.js";
import { cueReadabilityWarnings } from "../subtitles/quality.js";
import { parseSrt, subtitleDurationMilliseconds } from "../subtitles/srt.js";

async function askReview(rl: Interface, signal?: AbortSignal): Promise<string> {
  let onClose: () => void = () => {};
  const closed = new Promise<never>((_resolve, reject) => {
    onClose = () =>
      reject(new Error("Review input closed before confirmation"));
    rl.once("close", onClose);
  });
  try {
    return await Promise.race([
      rl.question(
        "Press Enter after editing to validate and render, or q to cancel: ",
        { signal },
      ),
      closed,
    ]);
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  } finally {
    rl.off("close", onClose);
  }
}

export async function reviewSubtitles(
  videoPath: string,
  subtitlePath: string,
  signal?: AbortSignal,
  dependencies: {
    ask?: (signal?: AbortSignal) => Promise<string>;
    report?: (message: string) => void;
    inspect?: (
      path: string,
      signal?: AbortSignal,
    ) => Promise<{ durationSeconds: number }>;
  } = {},
): Promise<void> {
  throwIfAborted(signal);
  const report =
    dependencies.report ?? ((message: string) => console.error(message));
  const media = dependencies.inspect ?? createMediaAdapter().inspectMedia;
  const metadata = await media(videoPath, signal);
  const durationMs = subtitleDurationMilliseconds(metadata.durationSeconds);
  const rl = dependencies.ask
    ? undefined
    : createInterface({
        input: process.stdin,
        output: process.stderr,
        terminal: process.stdin.isTTY === true,
      });
  const ask =
    dependencies.ask ??
    (rl === undefined
      ? undefined
      : (currentSignal?: AbortSignal) => askReview(rl, currentSignal));
  if (!ask) throw new Error("Subtitle review input is unavailable");
  try {
    report(`Edit the UTF-8 SRT in your preferred editor: ${subtitlePath}`);
    while (true) {
      throwIfAborted(signal);
      const answer = (await ask(signal)).trim().toLowerCase();
      throwIfAborted(signal);
      if (answer === "q") throw abortError();
      if (answer !== "") {
        report("Enter nothing to continue, or q to cancel.");
        continue;
      }
      let srt: string;
      try {
        srt = await readSubtitles(subtitlePath, signal);
      } catch (error) {
        if (!(error instanceof FileContentError)) throw error;
        report(`Subtitle validation failed: ${error.message}`);
        continue;
      }
      let cues;
      try {
        cues = parseSrt(srt, durationMs, { allowExtendedLayout: true });
      } catch (error) {
        report(
          `Subtitle validation failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      for (const [index, cue] of cues.entries()) {
        for (const warning of cueReadabilityWarnings(cue, index + 1)) {
          report(`Warning: ${warning}`);
        }
      }
      return;
    }
  } finally {
    rl?.close();
  }
}
