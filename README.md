# AI Status Deck

Stream Deck Neo keys showing Orca project status (4 keys) and AI usage (Claude Code, Codex, Gemini: 3 keys). Everything is local: no network, and no Orca tokens are used.

- Plan: [docs/PLAN.md](docs/PLAN.md)
- Verification spec and Phase 0 results: [docs/VERIFICATION_SPEC.md](docs/VERIFICATION_SPEC.md)
- Steps that need approval (Claude mirror, Stream Deck install, real-device check): [docs/PART_B_CHECKLIST.md](docs/PART_B_CHECKLIST.md)
- Phase 1 spec: [docs/specs/phase1/VERIFICATION.md](docs/specs/phase1/VERIFICATION.md), install guide: [docs/PHASE1_SETUP.md](docs/PHASE1_SETUP.md)

## 설치 (무설정)

[docs/PHASE1_SETUP.md](docs/PHASE1_SETUP.md)의 2단계만 따르면 됩니다: ① Orca 브리지 설치, ② Stream Deck 플러그인 설치(일반 사용자는 배포받은 `.streamDeckPlugin` 파일을 더블클릭, 개발자는 빌드 후 `streamdeck link`). PowerShell 스크립트 실행, 환경변수 등록, 재부팅은 필요 없습니다. 브리지와 플러그인은 `%LOCALAPPDATA%\AIStatusDeck`(브리지가 이 폴더 1개만 생성, 덱 경로는 항상 이 위치)과 `%USERPROFILE%` 아래 각 도구의 표준 사용량 파일을 기본 경로로 씁니다. 출하 코드는 외부 프로세스·외부 통신이 없고, 무설정 모드는 `%LOCALAPPDATA%`의 Windows 기본 사용자 ACL을 신뢰합니다. 소스 위치 변경·ACL 강화(`tools\init-deck-dir.ps1`, `tools\deck-env.ps1`, `AI_STATUS_DECK_LOCAL_ROOTS`)는 같은 문서의 고급 옵션입니다.

Claude 사용량 키는 Claude Code 설정(`%USERPROFILE%\.claude\settings.json`)에 `statusLine` 1줄이 등록돼 있고, 그 statusLine에 사용량 미러를 설치(고급 B)해야 값이 나옵니다. 미러는 고급 A 없이 같은 기본 경로(`%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`)에 기록합니다.

## Layout

| Path | What it is |
|---|---|
| `core/` | Shared modules (Node built-ins only): trusted-root file boundary + atomic snapshot channel (single source), usage normalization/cache/sources, agy/Codex/Claude readers, SVG rendering (remaining-% colour bands), project selector items/settings, key painter and timer scheduler |
| `bridge/` | Orca plugin `local.ai-status-bridge` (trusted-worker, `workspace:read` + `agent:read`) → `%LOCALAPPDATA%\AIStatusDeck\state.json` (creates only that last folder when missing) |
| `integrations/claude-statusline/` | Fail-open usage mirror for `statusline-command.js`, the patch generator and the reviewed diff |
| `streamdeck/` | Stream Deck plugin `local.ai-status-deck` (SDK 3.x, SDKVersion 2, Node 24): project and usage actions, PI with project dropdown, reference SVG/PNG samples (`samples/`, not shipped) |
| `test/` | `node:test` suites (TC-U/F/A/C/L/S/D/R/K/T/X) |
| `tools/` | Deck folder init (`init-deck-dir.ps1`), user environment registration (`deck-env.ps1`), Part B apply/rollback (`partb/`), sdpi-components pin check (`vendor-sdpi.mjs`), bridge copy sync (`sync-bridge-copy.mjs`), sample/icon generators |

## Commands

```powershell
node --test --test-reporter=spec test/     # core + tools + Phase 1
orca plugin test bridge                    # bridge: 15 tests (mock host)
node tools/sync-bridge-copy.mjs            # after editing core/atomic-file.mjs (copy -> bridge/src)
orca plugin validate bridge --json
node tools/gen-samples.mjs                 # SVG samples
powershell -NoProfile -ExecutionPolicy Bypass -File tools/gen-png-samples.ps1   # PNG samples + icons
```
