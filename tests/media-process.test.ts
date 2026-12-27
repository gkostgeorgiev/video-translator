import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  createProcessRunner,
  type ProcessSpawner,
} from "../src/media/process.js";

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit("close", null, "SIGTERM"));
    return true;
  }
}

test("process runner uses argument arrays and waits for output and exit", async () => {
  const child = new FakeChild();
  const start: ProcessSpawner = (command, args, options) => {
    assert.equal(command, "ffprobe");
    assert.deepEqual(args, ["-i", "C:\\Videos\\клип с място.mp4"]);
    assert.deepEqual(options, {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    queueMicrotask(() => {
      child.stdout.write("first ");
      child.stdout.write("second");
      child.stderr.write("warning");
      child.emit("close", 0, null);
    });
    return child;
  };
  assert.deepEqual(
    await createProcessRunner(start)("ffprobe", [
      "-i",
      "C:\\Videos\\клип с място.mp4",
    ]),
    { stdout: "first second", stderr: "warning" },
  );
});

test("process runner passes an explicit working directory without a shell", async () => {
  const child = new FakeChild();
  const run = createProcessRunner((_command, _args, options) => {
    assert.equal(options.cwd, "C:\\Videos\\тест с място");
    assert.equal(options.shell, false);
    queueMicrotask(() => child.emit("close", 0, null));
    return child;
  });
  await run("ffmpeg", ["-version"], undefined, {
    cwd: "C:\\Videos\\тест с място",
  });
});

test("process runner reports missing executables and unsuccessful exits", async () => {
  const startMissing: ProcessSpawner = () => {
    const child = new FakeChild();
    queueMicrotask(() => {
      child.emit(
        "error",
        Object.assign(new Error("not found"), { code: "ENOENT" }),
      );
      child.emit("close", -1, null);
    });
    return child;
  };
  await assert.rejects(
    createProcessRunner(startMissing)("ffmpeg", []),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "Failed to start or run ffmpeg" &&
      error.cause instanceof Error &&
      "code" in error.cause &&
      error.cause.code === "ENOENT",
  );

  const startFailure: ProcessSpawner = () => {
    const child = new FakeChild();
    queueMicrotask(() => {
      child.stderr.write("invalid media");
      child.emit("close", 1, null);
    });
    return child;
  };
  await assert.rejects(
    createProcessRunner(startFailure)("ffprobe", []),
    /exit 1.*invalid media/,
  );
});

test("cancellation terminates the child and waits for close", async () => {
  const controller = new AbortController();
  const child = new FakeChild();
  const run = createProcessRunner(() => child);
  const result = run("ffmpeg", [], controller.signal);
  controller.abort();
  assert.equal(child.killed, true);
  await assert.rejects(result, { name: "AbortError" });

  let started = false;
  const runAgain = createProcessRunner(() => {
    started = true;
    return new FakeChild();
  });
  await assert.rejects(runAgain("ffmpeg", [], controller.signal), {
    name: "AbortError",
  });
  assert.equal(started, false);
});

test("process runner stops a child that exceeds its output limit", async () => {
  const child = new FakeChild();
  const run = createProcessRunner(() => child);
  const result = run("ffprobe", []);
  child.stdout.write(Buffer.alloc(4 * 1024 * 1024 + 1));
  await assert.rejects(result, /output limit/);
  assert.equal(child.killed, true);
});
