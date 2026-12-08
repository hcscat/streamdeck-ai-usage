# AI Usage Deck 기획서 (v2: 순수 AI 구독 사용량 전용)

- 버전: 2.0 (2026-12-07). v1(AI 상태덱: Orca 프로젝트 상태 4키 + AI 사용량 3키)에서 Orca 브리지와 프로젝트 상태를 제거하고, AI 구독 사용량 표시만 남긴 단독 Stream Deck 플러그인으로 전환합니다.
- 대상: Windows 11, Stream Deck 7.6 이상(144×144 키), Node 24 런타임(Stream Deck 내장)
- 검증 명세: [`docs/specs/usage-only/VERIFICATION.md`](specs/usage-only/VERIFICATION.md). 설치: [`docs/PHASE1_SETUP.md`](PHASE1_SETUP.md)

## 1. 목표

- Claude, ChatGPT(Codex), Gemini 구독의 5시간·7일 창 사용량을 키 하나에 원형 링 + 리셋까지 남은 시간으로 보여 줍니다.
- 설치는 `.streamDeckPlugin` 파일 하나(더블클릭)와 Claude Code `statusLine` 1줄이면 끝납니다. 환경변수·스크립트·재부팅이 필요 없습니다.
- 모든 처리는 로컬 파일 읽기뿐입니다. 출하 코드는 외부 프로세스(`child_process`) 0건·외부 통신 0건입니다.
- 비제휴(not affiliated): Anthropic·OpenAI·Google과 제휴하지 않으며, 브랜드 아이콘은 구독을 구분하는 용도로만 씁니다.

## 2. 데이터 원본

| 키 | 원본 | 비고 |
|---|---|---|
| Claude | `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json` | 동봉 statusLine(`bin\claude-statusline.mjs`, 신규) 또는 기존 statusLine 패치(고급)가 `rate_limits`의 두 창만 기록 |
| ChatGPT | `%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` | Codex CLI 세션 기록의 tail만 비동기로 읽음. 계정이 바뀌면 계정 세대가 바뀜 |
| Gemini | `%USERPROFILE%\.gemini\antigravity-cli\quota-mirror\quota-snapshot.json` | `local.agy-usage` 미러 |

- 덱 폴더 `%LOCALAPPDATA%\AIStatusDeck`은 Claude 키가 보일 때(또는 속성 창에서 Claude로 바꿀 때) 플러그인이 비재귀로 한 번만 자동 생성합니다. LOCALAPPDATA 누락·깨진 설정·정션이면 아무것도 만들지 않습니다. statusLine 미러는 폴더를 만들지 않습니다.
- 무설정 모드는 `%LOCALAPPDATA%` 사용자 프로필의 Windows 기본 ACL(현재 사용자·SYSTEM·Administrators만 쓰기)을 신뢰합니다. 추가 ACL 강화와 원본 위치 변경은 선택 사항으로 `init-deck-dir.ps1`·`deck-env.ps1`(`AI_STATUS_DECK_LOCAL_ROOTS`, fail-closed)을 씁니다.
- 모든 읽기는 시스템 드라이브·같은 볼륨·정션 없음·실제 경로 일치·열린 핸들의 파일 ID를 확인한 뒤에만 합니다(공유 경계 `core/atomic-file.mjs`).

## 3. 키 디자인 (E안 v2)

- 144 캔버스, 모서리 18. 링 중심 (72,56), 반지름 40.25, 두께 13.5, 12시 방향 시작. 진행 호는 `0<pct<100`이고 오래되지 않았을 때만 둥근 끝.
- 링 안 메달리온(반지름 34.5, `#12151d`)에 공식 브랜드 아이콘 46px.
- 하단 1줄(y=131, 21px 굵게, 영어만): `5H 1h 49m`, `7D 3d 2h`, `5H <1m`, 값 없음 `5H --`.
- 배경: E1 어두운 브랜드색 + 신호등 링(기본), E2 선명한 브랜드색 + 흰·노랑·분홍 링, E3(`Traffic bg`) 배경 자체가 녹·노·빨.
- 상태: 리셋 시각이 지나면 잔여 100%·`--`·점선 링으로 보정. 오래된 값은 링 점선(`10 6`), 외곽 테두리 없음. 값 없음은 트랙만.

## 4. 동작

- **색 구간:** 잔여 기준 녹 ≥51, 빨 <20 / 사용 기준 녹 ≤49, 빨 >80. 속성 창에서 1~99로 조정(역전은 맞바꿈).
- **깜빡임:** 구간 악화, 깜빡임 기준(잔여 ≤20·사용 ≥80) 진입, 리셋 완료(원본 사용량이 정확히 0) 때 한 번. 0.4초 반주기 × 6프레임, OFF 프레임은 `#0f172a` 배경 + 상태색 8px 테두리. 타이머는 깜빡이는 키가 있을 때만 1개.
- **오경보 억제:** 처음 표시·재시작·키 재등장·설정 변경·계정 변경·절전 복귀는 기준선만 다시 잡습니다. 값 없음·오래된 값·오류·유지 값은 깜빡임을 일으키지 않습니다.
- **클릭:** 짧게·길게 모두 그 구독만 즉시 다시 읽고(동시 요청은 1회 읽기 공유, 2초 시간 초과) 정상이면 체크, 아니면 경고를 보여 줍니다. 깜빡이는 중이면 먼저 멈추고 정지 프레임을 보냅니다. 1초 안의 연타는 다시 그리기만 합니다. 설정은 쓰지 않습니다.
- **주기:** 보이는 키의 구독만 다음 분 경계 또는 15초 중 먼저 오는 때 읽습니다. 보이는 키가 없으면 읽지 않습니다.

## 5. 배포

- 단일 `.streamDeckPlugin`에 `bin/plugin.js`(SDK 번들), `bin/claude-statusline.mjs`(동봉 statusLine 번들), `ui/usage.html`·`ui/usage.js`, 해시 고정 `ui/sdpi-components.js`, `ui/THIRD_PARTY_LICENSES.txt`, 이미지가 포함됩니다.
- 배포자는 `streamdeck pack` 후 `tools/inspect-pack.mjs`로 `.gitattributes`·테스트·샘플·소스·소스맵이 없고 필수 파일이 있는지, 동봉 스크립트에 네트워크·프로세스·동적 코드가 없는지 확인합니다.
- `streamdeck/.gitattributes`의 `local.ai-status-deck.sdPlugin/ui/sdpi-components.js -text` 규칙으로 체크아웃 줄바꿈 변환을 막아 고정 해시를 유지합니다. 이 파일은 플러그인 폴더 밖이라 패키지에 들어가지 않습니다.

## 6. 제외 (v1에서 제거)

- Orca 브리지(`local.ai-status-bridge`)와 프로젝트 상태 키, 프로젝트 속성 창·이미지·샘플, 브리지 사본 동기화 도구와 관련 테스트.
- 클릭으로 창·모드를 바꾸던 동작(속성 창 설정으로 이동).

## 7. 남은 확인 (실기기)

- 테스트용 키에서 E1/E2/E3·깜빡임·클릭 피드백을 확인합니다. Claude Code에서는 동봉 statusLine의 표시와 사용량 기록을 확인합니다.
