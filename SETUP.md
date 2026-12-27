# Local setup

These steps assume Windows 11 with Node.js LTS (24 or newer), FFmpeg/FFprobe,
VS Code, and Git for Windows already installed.

```powershell
git clone https://github.com/gkostgeorgiev/video-translator.git
cd video-translator
code .
node --version
npm --version
git --version
ffmpeg -version
ffprobe -version
npm ci
```

If a verification command fails, check the existing installation and PATH.
The current foundation does not invoke FFmpeg or FFprobe.

Run the checks and help-only CLI:

```powershell
npm test
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run dev -- --help
node dist/index.js --help
```

Use `npm run format` to apply formatting. `npm ci` installs development tools
from the lockfile; it does not install Ollama or download AI models.

## Later phases

In Phase 1, once media processing exists, perform a Windows smoke test with a
local clip whose path includes spaces and Cyrillic characters. Verify detection,
metadata and audio-stream inspection, extracted audio and cleanup, and confirm
the source remains unchanged. This test is not available in the current scaffold.

Ollama installation and model selection belong to Phase 3, not initial setup.
Before selecting Qwen3 4B, verify its exact Ollama tag, licence, hardware fit,
and Bulgarian translation quality. No translation or model setup is implemented.
