# AI Status Deck

Stream Deck Neo keys showing Orca project status (4 keys) and AI usage (Claude Code, Codex, Gemini: 3 keys). Everything is local: no network, and no Orca tokens are used.

- Plan: [docs/PLAN.md](docs/PLAN.md)
- Verification spec and Phase 0 results: [docs/VERIFICATION_SPEC.md](docs/VERIFICATION_SPEC.md)
- Steps that need approval (Claude mirror, Stream Deck install, real-device check): [docs/PART_B_CHECKLIST.md](docs/PART_B_CHECKLIST.md)
- Phase 1 spec: [docs/specs/phase1/VERIFICATION.md](docs/specs/phase1/VERIFICATION.md), run guide (user environment, bridge, rebuild, dropdown): [docs/PHASE1_SETUP.md](docs/PHASE1_SETUP.md)

## Layout

| Path | What it is |
|---|---|
| `core/` | Shared modules (Node built-ins only): trusted-root file boundary + atomic snapshot channel (single source), usage normalization/cache/sources, agy/Codex/Claude readers, SVG rendering (remaining-% colour bands), project selector items/settings, key painter and timer scheduler |
| `bridge/` | Orca plugin `local.ai-status-bridge` (trusted-worker, `workspace:read` + `agent:read`) → `%LOCALAPPDATA%\AIStatusDeck\state.json` |
| `integrations/claude-statusline/` | Fail-open usage mirror for `statusline-command.js`, the patch generator and the reviewed diff |
| `streamdeck/` | Stream Deck plugin `local.ai-status-deck` (SDK 3.x, SDKVersion 2, Node 24): project and usage actions, PI with project dropdown, reference SVG/PNG samples (`samples/`, not shipped) |
| `test/` | `node:test` suites (TC-U/F/A/C/L/S/D/R/K/T/X) |
| `tools/` | Deck folder init (`init-deck-dir.ps1`), user environment registration (`deck-env.ps1`), Part B apply/rollback (`partb/`), sdpi-components pin check (`vendor-sdpi.mjs`), bridge copy sync (`sync-bridge-copy.mjs`), sample/icon generators |

## Commands

```powershell
node --test --test-reporter=spec test/     # core + tools + Phase 1
orca plugin test bridge                    # bridge: 8 tests (mock host)
node tools/sync-bridge-copy.mjs            # after editing core/atomic-file.mjs (copy -> bridge/src)
orca plugin validate bridge --json
node tools/gen-samples.mjs                 # SVG samples
powershell -NoProfile -ExecutionPolicy Bypass -File tools/gen-png-samples.ps1   # PNG samples + icons
```
