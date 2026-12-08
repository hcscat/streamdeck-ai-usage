# AI Usage Deck

Stream Deck keys that show AI subscription usage for Claude, ChatGPT (Codex) and Gemini: a ring with the remaining (or used) % of the 5-hour or 7-day window and the time until it resets. Everything is local: the plugin reads local files only (zero network) and starts no other process.

[hcscat/streamdeck-ai-usage](https://github.com/hcscat/streamdeck-ai-usage) is an independent project. It is not affiliated with Elgato, Anthropic, OpenAI or Google. Brand icons identify the subscription shown on each key.

- Install guide: [docs/PHASE1_SETUP.md](docs/PHASE1_SETUP.md)
- Plan: [docs/PLAN.md](docs/PLAN.md)
- v2 verification spec: [docs/specs/usage-only/VERIFICATION.md](docs/specs/usage-only/VERIFICATION.md)
- Existing statusLine patch (advanced): [docs/PART_B_CHECKLIST.md](docs/PART_B_CHECKLIST.md) B-1. Earlier phase records: [docs/VERIFICATION_SPEC.md](docs/VERIFICATION_SPEC.md)

## 설치 (무설정)

[docs/PHASE1_SETUP.md](docs/PHASE1_SETUP.md)의 2단계만 따르면 됩니다.

1. **Stream Deck 플러그인:** 배포받은 `local.ai-status-deck.streamDeckPlugin` 파일 하나를 더블클릭합니다(배포자는 `streamdeck pack`으로 만들고, 개발자는 빌드 후 `streamdeck link`).
2. **Claude 사용량:** Claude Code 설정(`%USERPROFILE%\.claude\settings.json`)에 플러그인 동봉 스크립트 `bin\claude-statusline.mjs`를 `statusLine` 1줄로 등록합니다. 이미 자기 statusLine이 있으면 그대로 두고 검토된 기존 statusLine 패치(고급 B)를 씁니다.

PowerShell 스크립트 실행, 환경변수 등록, 재부팅은 필요 없습니다. ChatGPT는 Codex CLI의 로컬 세션 기록(`%USERPROFILE%\.codex`), Gemini는 `local.agy-usage` 미러(`%USERPROFILE%\.gemini\antigravity-cli\quota-mirror`), Claude는 statusLine이 쓰는 `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`을 읽습니다. 덱 폴더는 Claude 키가 처음 보일 때 플러그인이 이 폴더 하나만 만듭니다. 출하 코드는 외부 프로세스·외부 통신이 없고, 무설정 모드는 `%LOCALAPPDATA%`의 Windows 기본 사용자 ACL을 신뢰합니다. 소스 위치 변경·ACL 강화(`tools\init-deck-dir.ps1`, `tools\deck-env.ps1`, `AI_STATUS_DECK_LOCAL_ROOTS`)는 같은 문서의 고급 옵션입니다.

키를 누르면 그 구독의 로컬 파일을 즉시 다시 읽습니다. 색 구간(잔여 51/20, 사용 49/80)과 깜빡임 기준, 배경 스타일(E1 어두운 브랜드·E2 선명한 브랜드·E3 신호등 배경)은 속성 창에서 바꿉니다.

## Layout

| Path | What it is |
|---|---|
| `core/` | Shared modules (Node built-ins only): trusted-root file boundary, deck folder guard, usage normalization/cache/sources and the click refresher, Codex/Gemini/Claude readers, colour bands, blink state machine and scheduler, SVG ring rendering, key painter |
| `integrations/claude-statusline/` | Bundled Claude statusLine (`ai-status-deck-statusline.mjs`, built into the plugin as `bin/claude-statusline.mjs`), the fail-open usage mirror, and the reviewed patch for an existing `statusline-command.js` |
| `streamdeck/` | Stream Deck plugin `local.ai-status-deck` (SDK 3.x, SDKVersion 2, Node 24): one usage action, Property Inspector (`ui/usage.html` + `ui/usage.js`, pinned `sdpi-components.js`), reference SVG/PNG samples (`samples/`, not shipped) |
| `test/` | `node:test` suites |
| `tools/` | Deck folder init (`init-deck-dir.ps1`), user environment registration (`deck-env.ps1`), statusLine patch apply/rollback (`partb/`), sdpi-components pin check (`vendor-sdpi.mjs`), package inspection (`inspect-pack.mjs`), sample/icon generators |

## Commands

```powershell
node --test --test-reporter=spec test/                         # all suites
node tools/vendor-sdpi.mjs --check                             # pinned PI library
node tools/gen-samples.mjs                                     # SVG samples
powershell -NoProfile -ExecutionPolicy Bypass -File tools/gen-png-samples.ps1   # PNG samples + icons
# in streamdeck/: npm run typecheck; npm run build; streamdeck validate local.ai-status-deck.sdPlugin
# streamdeck pack local.ai-status-deck.sdPlugin -o <out>; node ../tools/inspect-pack.mjs <out>/local.ai-status-deck.streamDeckPlugin
```

## License

Project code is available under the [MIT License](LICENSE). The bundled `sdpi-components` library and its Lit dependencies carry the licenses in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt), which is also included in the plugin package.
