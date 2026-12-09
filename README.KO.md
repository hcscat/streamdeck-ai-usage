[English](README.md) | [한국어](README.KO.md)

# AI Usage Deck

AI Usage Deck은 Stream Deck에서 Claude, ChatGPT(Codex), Gemini 구독 사용량을 보여 줍니다. 각 키의 원형 링에 5시간 또는 7일 구간의 잔여율이나 사용률을 표시하고, 리셋까지 남은 시간도 함께 보여 줍니다. 플러그인은 로컬 사용량 파일을 읽으며 외부 네트워크 요청이나 외부 프로세스 실행이 없습니다.

[hcscat/streamdeck-ai-usage](https://github.com/hcscat/streamdeck-ai-usage)는 독립 프로젝트이며 Elgato, Anthropic, OpenAI, Google과 제휴하지 않습니다. 브랜드 아이콘은 각 키에 표시되는 구독을 구분하는 용도로 사용합니다.

- [설치 가이드](docs/PHASE1_SETUP.md)
- [프로젝트 기획서](docs/PLAN.md)
- [v2 검증 명세](docs/specs/usage-only/VERIFICATION.md)
- [기존 Claude statusLine 패치(B-1)](docs/PART_B_CHECKLIST.md)
- [이전 단계 검증 기록](docs/VERIFICATION_SPEC.md)

## 무설정 설치

[설치 가이드](docs/PHASE1_SETUP.md)의 두 단계를 따르면 됩니다. 기본 설치에는 PowerShell 스크립트 실행, 환경 변수 설정, 재부팅이 필요 없습니다.

1. **Stream Deck 플러그인을 설치합니다.** 배포받은 `local.ai-status-deck.streamDeckPlugin` 파일을 더블클릭합니다. 배포자는 `streamdeck pack`으로 패키지를 만들고, 개발자는 빌드 후 `streamdeck link`로 로컬 사본을 불러올 수 있습니다.
2. **Claude 사용량을 연결합니다.** Claude Code의 `%USERPROFILE%\.claude\settings.json`에 동봉된 `bin\claude-statusline.mjs`를 실행하는 `statusLine` 설정 1줄을 추가합니다. 이미 `statusLine`을 사용 중이라면 기존 설정을 유지하고 설치 가이드의 고급 옵션 B에 따라 패치를 적용합니다.

| 구독 | 로컬 사용량 원본 |
|---|---|
| Claude | `statusLine`이 `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`을 기록합니다. Claude 키가 처음 표시될 때 필요하면 플러그인이 `AIStatusDeck` 폴더 하나만 만듭니다. |
| ChatGPT | `%USERPROFILE%\.codex` 아래의 Codex CLI 세션 기록을 읽습니다. |
| Gemini | `%USERPROFILE%\.gemini\antigravity-cli\quota-mirror` 아래의 `local.agy-usage` 미러를 읽습니다. |

무설정 모드는 사용자의 `%LOCALAPPDATA%` 폴더에 적용되는 Windows 기본 ACL을 신뢰합니다. 원본 위치 변경과 폴더 권한 강화 방법은 설치 가이드의 고급 옵션을 참고하세요. 이 옵션에는 `tools\init-deck-dir.ps1`, `tools\deck-env.ps1`, `AI_STATUS_DECK_LOCAL_ROOTS`를 사용합니다.

## 키 동작과 옵션

키를 누르면 해당 구독의 로컬 사용량 파일을 즉시 다시 읽습니다. 속성 창에서 링 색상 구간과 깜빡임 기준, 배경 스타일을 변경할 수 있습니다.

- **링 색상.** 잔여 모드에서는 51% 이상이면 초록색, 20% 미만이면 빨간색입니다. 사용 모드에서는 49% 이하이면 초록색, 80%를 넘으면 빨간색입니다. 두 구간 사이는 노란색입니다.
- **깜빡임 기준.** 기본값은 잔여율 20% 이하 또는 사용률 80% 이상입니다.
- **배경 스타일.** E1은 어두운 브랜드 색상, E2는 선명한 브랜드 색상, E3는 사용량 구간에 따른 배경색을 사용합니다.

## 저장소 구성

| 경로 | 내용 |
|---|---|
| `core/` | Node.js 내장 모듈로만 구현한 공용 로직입니다. 신뢰 경로 검사, 덱 폴더 준비, 사용량 정규화와 캐시, 공급자별 파일 읽기, 키 입력 시 갱신, 색상 구간, 깜빡임 예약, 키 SVG 렌더링을 담당합니다. |
| `integrations/claude-statusline/` | `bin/claude-statusline.mjs`로 번들되는 Claude의 `ai-status-deck-statusline.mjs`, 오류가 나도 상태줄 출력을 유지하는 사용량 미러, 기존 `statusline-command.js`용 패치가 있습니다. |
| `streamdeck/` | `local.ai-status-deck` 플러그인(SDK 3.x, SDKVersion 2, Node 24), 사용량 액션과 속성 창(`ui/usage.html`, `ui/usage.js`, 버전이 고정된 `sdpi-components.js`), `samples/` 아래의 참고용 SVG/PNG 파일이 있습니다. 샘플은 소스 저장소에만 둡니다. |
| `test/` | `node:test` 기반 자동화 테스트가 있습니다. |
| `tools/` | 덱 폴더 준비(`init-deck-dir.ps1`), 사용자 환경 설정(`deck-env.ps1`), 상태줄 패치와 롤백(`partb/`), 라이브러리 검증(`vendor-sdpi.mjs`), 패키지 검사(`inspect-pack.mjs`), 샘플과 아이콘 생성 도구가 있습니다. |

## 명령

저장소 루트에서 테스트를 실행하고 고정된 라이브러리를 검증하거나 참고 이미지를 다시 생성합니다.

```powershell
node --test --test-reporter=spec test/
node tools/vendor-sdpi.mjs --check
node tools/gen-samples.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools/gen-png-samples.ps1
```

의존성을 설치한 뒤 `streamdeck/`에서 아래 명령을 실행합니다. 패키지는 `.tmp/`에 생성됩니다.

```powershell
npm run typecheck
npm run build
streamdeck validate local.ai-status-deck.sdPlugin
streamdeck pack local.ai-status-deck.sdPlugin -o .tmp
node ../tools/inspect-pack.mjs .tmp/local.ai-status-deck.streamDeckPlugin
```

## 라이선스

프로젝트 코드는 [MIT 라이선스](LICENSE)로 제공됩니다. 동봉된 `sdpi-components`와 그 의존성인 Lit의 라이선스 전문은 [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt)에서 확인할 수 있습니다. 플러그인 패키지에도 이 고지문이 포함됩니다.
