[English](README.md) | [한국어](README.KO.md)

# AI Usage Deck

AI Usage Deck shows Claude, ChatGPT (Codex), and Gemini subscription usage on Stream Deck. Each key displays the remaining or used percentage for a 5-hour or 7-day window as a ring, along with the time until it resets. The plugin reads local usage files, makes no external network requests, and starts no external processes.

[hcscat/streamdeck-ai-usage](https://github.com/hcscat/streamdeck-ai-usage) is an independent project. It is not affiliated with Elgato, Anthropic, OpenAI, or Google. The brand icons identify the subscription shown on each key.

- [Installation guide (Korean)](docs/PHASE1_SETUP.md)
- [Project plan (Korean)](docs/PLAN.md)
- [v2 verification specification (Korean)](docs/specs/usage-only/VERIFICATION.md)
- [Existing Claude statusLine patch, section B-1 (Korean)](docs/PART_B_CHECKLIST.md)
- [Earlier verification records (Korean)](docs/VERIFICATION_SPEC.md)

## Zero-config installation

Follow the two steps in the [installation guide](docs/PHASE1_SETUP.md). The default setup requires no PowerShell scripts, environment variable setup, or reboot.

1. **Install the Stream Deck plugin.** Double-click the distributed `local.ai-status-deck.streamDeckPlugin` file. Distributors create the package with `streamdeck pack`. Developers can build and run `streamdeck link` to load a local copy.
2. **Connect Claude usage.** Add one `statusLine` entry to Claude Code's `%USERPROFILE%\.claude\settings.json` to run the bundled `bin\claude-statusline.mjs` script. If you already use a `statusLine`, keep it and follow advanced option B in the installation guide to patch it.

| Subscription | Local usage source |
|---|---|
| Claude | The `statusLine` writes `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`. When a Claude key first appears, the plugin creates only the `AIStatusDeck` folder if needed. |
| ChatGPT | Codex CLI session logs under `%USERPROFILE%\.codex`. |
| Gemini | The `local.agy-usage` mirror under `%USERPROFILE%\.gemini\antigravity-cli\quota-mirror`. |

Zero-config mode trusts the default Windows ACL for the user's `%LOCALAPPDATA%` folder. The installation guide's advanced options cover changing source locations and hardening folder permissions with `tools\init-deck-dir.ps1`, `tools\deck-env.ps1`, and `AI_STATUS_DECK_LOCAL_ROOTS`.

## Key behavior and options

Press a key to reread the local usage file for that subscription immediately. The Property Inspector lets you change the ring color and blink thresholds, as well as the background style.

- **Ring colors.** In remaining mode, green starts at 51% and red applies below 20%. In used mode, green extends through 49% and red applies above 80%. Values between those bands are yellow.
- **Blink thresholds.** The defaults are 20% or less remaining and 80% or more used.
- **Background styles.** E1 uses a dark brand color, E2 uses a vivid brand color, and E3 colors the background by usage band.

## Layout

| Path | Contents |
|---|---|
| `core/` | Shared modules using Node.js built-ins for trusted path checks, deck folder setup, usage normalization and caching, provider reads, key-press refresh, color bands, blink scheduling, and SVG key rendering. |
| `integrations/claude-statusline/` | The Claude `ai-status-deck-statusline.mjs` script, bundled as `bin/claude-statusline.mjs`, the usage mirror that preserves statusLine output on failure, and the patch for an existing `statusline-command.js`. |
| `streamdeck/` | The `local.ai-status-deck` plugin (SDK 3.x, SDKVersion 2, Node 24), its usage action and Property Inspector (`ui/usage.html`, `ui/usage.js`, and pinned `sdpi-components.js`), and reference SVG/PNG files under `samples/`. Samples stay in the source tree. |
| `test/` | Automated tests using `node:test`. |
| `tools/` | Deck folder setup (`init-deck-dir.ps1`), user environment setup (`deck-env.ps1`), statusLine patch and rollback (`partb/`), vendor verification (`vendor-sdpi.mjs`), package inspection (`inspect-pack.mjs`), and sample and icon generators. |

## Commands

Run tests, verify the pinned library, and regenerate the reference images from the repository root.

```powershell
node --test --test-reporter=spec test/
node tools/vendor-sdpi.mjs --check
node tools/gen-samples.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools/gen-png-samples.ps1
```

Run the following from `streamdeck/` after installing dependencies. The package is written to `.tmp/`.

```powershell
npm run typecheck
npm run build
streamdeck validate local.ai-status-deck.sdPlugin
streamdeck pack local.ai-status-deck.sdPlugin -o .tmp
node ../tools/inspect-pack.mjs .tmp/local.ai-status-deck.streamDeckPlugin
```

## License

The project code is available under the [MIT License](LICENSE). The bundled `sdpi-components` library and its Lit dependencies carry the licenses in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt). The plugin package includes a copy of that notice.
