import { request } from "node:http";
import { abortError, throwIfAborted } from "../media/process.js";

export type OllamaRequest = (
  path: "/api/show" | "/api/chat",
  body: object,
  signal?: AbortSignal,
) => Promise<unknown>;

const responseLimit = 1024 * 1024;
const requestTimeoutMs = 5 * 60 * 1000;

export function createOllamaRequest(port = 11434): OllamaRequest {
  return (path, body, signal) =>
    new Promise((resolve, reject) => {
      try {
        throwIfAborted(signal);
        const timeout = AbortSignal.timeout(requestTimeoutMs);
        const requestSignal = signal
          ? AbortSignal.any([signal, timeout])
          : timeout;
        const data = Buffer.from(JSON.stringify(body), "utf8");
        const req = request(
          {
            hostname: "127.0.0.1",
            port,
            path,
            method: "POST",
            headers: {
              "content-type": "application/json",
              "content-length": data.length,
            },
            signal: requestSignal,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > responseLimit) {
                const error = new Error(
                  "Ollama response exceeds the size limit",
                );
                reject(error);
                res.destroy(error);
              } else {
                chunks.push(chunk);
              }
            });
            res.on("error", (error) => {
              if (signal?.aborted) reject(abortError());
              else if (timeout.aborted)
                reject(new Error("Ollama request timed out"));
              else reject(error);
            });
            res.on("aborted", () => {
              if (signal?.aborted) reject(abortError());
              else if (timeout.aborted)
                reject(new Error("Ollama request timed out"));
              else reject(new Error("Ollama response was interrupted"));
            });
            res.on("end", () => {
              if (res.statusCode !== 200) {
                reject(
                  new Error(
                    res.statusCode === 404 && path === "/api/show"
                      ? "Ollama model not found; pull the selected model locally first"
                      : `Ollama request failed with HTTP ${res.statusCode}`,
                  ),
                );
                return;
              }
              try {
                const value: unknown = JSON.parse(
                  Buffer.concat(chunks).toString("utf8"),
                );
                resolve(value);
              } catch (error) {
                reject(
                  new Error("Ollama returned invalid JSON", { cause: error }),
                );
              }
            });
          },
        );
        req.on("error", (error) => {
          if (signal?.aborted) {
            reject(abortError());
          } else if (timeout.aborted) {
            reject(new Error("Ollama request timed out"));
          } else {
            reject(
              new Error(
                "Local Ollama request failed; check that Ollama is running",
                { cause: error },
              ),
            );
          }
        });
        req.end(data);
      } catch (error) {
        reject(error);
      }
    });
}
