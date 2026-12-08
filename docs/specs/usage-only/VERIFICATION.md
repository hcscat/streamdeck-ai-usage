# AI Usage Deck v2 검증 명세 (순수 AI 구독 사용량 전용)

- 범위: M1~M5 (Orca 프로젝트 상태·브리지 제거, E안 1.5x 원형 링, 클릭 즉시 갱신·사용자 경계, 배경 반전 깜빡임, 문서·샘플·패키징·보안).
- 자동 테스트: `test/usage-only.test.mjs`(UX·UR·UB·UC·UA·UP), 보존 회귀는 기존 `test/*.test.mjs`(U·F·A·C·L·T·Z·X 중 브리지·프로젝트 무관 항목).
- 실패 시 불변 조건: 실제 `%LOCALAPPDATA%\AIStatusDeck`, User 환경변수, Stream Deck 설치 상태, Orca 플러그인은 테스트가 바꾸지 않습니다(모든 쓰기는 `%TEMP%` 아래 임시 폴더).

## 최종 검토 회귀

| ID | 입력과 확인 방법 | 통과 기준 |
|---|---|---|
| UX09 | 합성 ZIP에 외부 네트워크 API, SDK 유사 호출, 중복 파일을 넣고 검사 | 검토한 SDK의 로컬 통신 코드만 허용, 그 밖의 네트워크 호출과 중복 항목은 거부 |
| UX10 | 실제 배포 구성요소와 한 바이트를 바꾼 구성요소를 일반 ZIP·ZIP64에 넣고 검사 | ZIP에서 꺼낸 바이트의 SHA-256이 빌드와 같은 고정값일 때만 통과. 실제 패키지도 같은 검사 수행 |
| UX11 | 명시 볼륨 경로와 누락·빈 문자열·공백 `LOCALAPPDATA`로 덱 승인 및 생성 호출 | `deck_not_default` 또는 `create_not_default_root`를 반환하고 디스크를 확인하거나 생성하지 않음 |
| T09A | 임시 덱에 구 `state.json`, 구 임시 파일, `claude-usage.json`을 넣고 롤백 | 구 파일이 있으면 각각 종료 코드 36과 파일 보존, 사용량 파일과 그 임시 파일만 남으면 정상 롤백 |
| UA14 | 정상 기준선 사이에 `stale`, `held`, 음수·100 초과·비유한 사용량 관찰을 투입 | 관찰이 경보·기준선 변경을 일으키지 않음. 다음 유효 관찰로 경보 판정. 보정된 리셋도 `held`면 건너뜀 |
| UC07 | 깜빡이는 키를 누르고 즉시 갱신 중 악화 관찰을 전달. 성공·실패 피드백과 다른 키의 동작 확인 | 클릭 키는 즉시 취소하고 정지 프레임 전송 후 피드백을 완료. 그 사이 클릭 키의 경보 재시작을 억제하고 다른 키는 정상 반응 |
| UR14 | 미래 리셋으로 정규화된 관찰을 리셋 직전·정각·경과 시각에 다시 렌더 | 정각부터 잔여 100/사용 0, 안전색, 점선 링, `5H --`. 입력값 불변 |

## 인터페이스

| 모듈 | 공개 API | 제약 |
|---|---|---|
| `core/deck-dir.mjs` | `deckLocation(env)`, `createDeckDirGuard({env, ensure, fs})` → `onClaudeKey()` | 덱 루트가 없거나(LOCALAPPDATA 누락·깨진 설정) 거부되면 `ensure`를 부르지 않음. 성공 후 재호출 없음 |
| `core/usage-bands.mjs` | `DEFAULT_BANDS`, `sanitizeBands(s)`, `bandOf(view, mode, bands)`, `inBlinkZone(view, mode, bands)`, `sanitizeUsageSettings(raw)`, `settingsHash(s)` | 값 `1~99` 정수, 역전 시 맞바꿈(입력 객체 불변), `S == D` 2색 |
| `core/render.mjs` | `renderUsageKey({provider, window, mode, usage, now, bgStyle, trafficBg, bands, frame})` → `{svg, hash}`, `usageView(usage, now)`, `ICONS`, `RING` | 144×144, 외부 URL·`<image>` 0건 |
| `core/usage-alert.mjs` | `createUsageAlert()` → `observe(id, o)`·`forget(id)`·`rebaselineAll()`, `createBlinkScheduler({now, setTimeout, clearTimeout, onTick})`, `createClickController(deps)`, `clickFeedback(result, window)` | 반주기 400 ms × 6프레임 |
| `core/usage-sources.mjs` | `createUsageRefresher({env, cache, providers, timeoutMs, now, onResult})` → `refresh(name)` | 같은 provider 동시 호출은 1회 읽기·1회 캐시 반영 공유 |
| `core/usage-cache.mjs` | `apply()` 결과에 `[ACCOUNT_GENERATION]` 심볼 | JSON·`Object.keys`에 나타나지 않음 |

설정(`UsageSettings`): `provider`(`claude`·`codex`·`gemini`, 입력 `chatgpt`→`codex`), `window`(`5h`·`7d`), `mode`(`remaining`·`used`), `bgStyle`(`e1` 기본·`e2`), `trafficBg`(기본 `false`), `remSafe/remDanger/remBlinkAt`(51/20/20), `usedSafe/usedDanger/usedBlinkAt`(49/80/80), `blinkEnabled`(기본 `true`).

## UX. 구조 정리 (M1)

| ID | 시나리오 | 기대 결과 | 확인 |
|---|---|---|---|
| UX01 | 브리지·프로젝트 제거 | `bridge/`, `tools/sync-bridge-copy.mjs`, `core/state.mjs`·`project-settings.mjs`·`project-inspector.mjs`, `ui/project.html`, `imgs/*/project*`, `samples/project*` 없음. 루트 `package.json`에 `test:bridge`·`validate:bridge` 없음. 코드에 `state.json`·`HEARTBEAT`·`watchJson`·`writeJsonAtomic` 없음 | 정적 |
| UX02 | manifest | UUID `local.ai-status-deck`, Version `0.2.0.0`, Name `AI Usage Deck`, 지정 Description, 액션 `local.ai-status-deck.usage` 1개, 문자열에 `Orca` 없음 | 정적 |
| UX03 | `.gitattributes` 이관 | `streamdeck/.gitattributes`에 `local.ai-status-deck.sdPlugin/ui/sdpi-components.js -text`, `ui/.gitattributes`·루트 `.gitattributes` 없음. autocrlf=true 체크아웃에서 바이트 유지(양성)·규칙 없으면 변형 및 빌드 게이트 거부(대조) | git 임시 저장소 |
| UX04 | 덱 위치 이관·Claude 읽기 회귀 | `deckLocation`이 `core/deck-dir.mjs`에서 `<LOCALAPPDATA>\AIStatusDeck` 반환, `claudeLocation`이 같은 폴더의 `claude-usage.json` | 단위 |
| UX05 | 덱 폴더 생성 가드 | Claude 트리거에서만 비재귀 `mkdir` 1회. LOCALAPPDATA 누락·깨진 `AI_STATUS_DECK_LOCAL_ROOTS`·정션 → `mkdir` 0회로 거부. 성공 후 재호출 시 `ensure` 미호출 | 단위(fs 스파이) |
| UX06 | 플러그인 배선 | `plugin.ts`에 `ProjectAction`·`setSettings(` 없음, `onClaudeKey()`는 `onWillAppear`·`onDidReceiveSettings`의 Claude 분기에서만 호출, `willDisappear`에서 깜빡임·경보 정리 | 정적 |
| UX07 | 패키지 산출물 | `.streamDeckPlugin` 항목에 `.gitattributes`·`*.test.*`·`samples/`·`src/`·`*.map` 없음, `manifest.json`·`bin/plugin.js`·`bin/claude-statusline.mjs`·`ui/usage.html`·`ui/usage.js` 있음, 텍스트 항목에 외부 URL·네트워크 API 없음, `bin/node-compile-cache/` 없음. `bin/plugin.js`는 SDK 내부 `this.#fetch(command, event)`(로컬 WebSocket 요청)만 허용하고 전역 `fetch(`·`globalThis.fetch`는 거부 | `tools/inspect-pack.mjs`(수동 실행 + 단위: 합성 zip) |
| UX08 | 빌드 캐시 정리 | `npm run build`가 개발 링크 실행으로 남은 `bin/node-compile-cache`만 지우고 다른 산출물은 유지, 잠겨 있으면 빌드는 경고만 하고 패키지 검사가 거부 | 단위(임시 폴더) |
| UX12 | 패키지의 제3자 라이선스 | `ui/THIRD_PARTY_LICENSES.txt`가 없거나 루트의 고지와 내용이 다르면 거부. 원문을 포함한 ZIP·ZIP64는 통과하고 `ui/sdpi-components.js` SHA-256 검사도 유지 | 단위(합성 ZIP)·실제 패키지 |
| A03 | 실제 Gemini 스냅샷 읽기 | Windows 기본 설정은 사용자 프로필 아래의 미러를 읽고, 고급 설정은 고정 볼륨 경로를 사용. 두 경우 모두 5시간·7일 창을 읽은 뒤 원본 바이트와 수정 시각이 동일 | 로컬 읽기 전용 |

## UR. E안 v2 렌더 (M2)

| ID | 시나리오 | 기대 결과 |
|---|---|---|
| UR01 | 링 기하 | `rx="18"`, 트랙 `circle cx=72 cy=56 r=40.25 stroke-width=13.5`, 진행 호 `rotate(-90 72 56)`, 메달리온 `r=34.5 fill=#12151d` |
| UR02 | 공식 아이콘 | provider별 지정 path와 기하가 같은 정규화 path(Claude `#D97757` nonzero, ChatGPT `#FFFFFF` evenodd, Gemini `#3186FF` + 3 그라데이션 지정 좌표·offset 0.46, 24×24 아이콘 좌표계 `userSpaceOnUse`), 46px = `<g transform="translate(49 33) scale(1.9166666666666667)">`, `href`·`<image`·`http` 없음 |
| UR03 | 하단 1줄 | `y=131` `font-size=21` bold: `5H 1h 49m`, `7D 3d 2h`, `5H <1m`, 값 없음 `5H --`. `%`·한글·모델명 없음 |
| UR04 | 진행 호 | 잔여 모드=잔여 %, 사용 모드=사용 %. `0<pct<100`이고 비-Stale일 때만 `stroke-linecap="round"`, 100%는 전체 원, 0%는 호 없음 |
| UR05 | E1 | 배경 Claude `#231612`·ChatGPT `#10201d`·Gemini `#131a2e` + 얇은 테두리, 링 신호등색(녹·노·빨) |
| UR06 | E2 | 배경 `#9a4322`·`#0f766e`·`#1d4ed8`, 링 `#ffffff`·`#fef08a`·`#fecaca` |
| UR07 | E3(`trafficBg`) | 배경 `#15803d`/`#eab308`/`#dc2626`, fg `#ffffff`/`#111827`/`#ffffff`, 링 fg색, 메달리온 유지 |
| UR08 | 리셋 경과 보정 | `resets_at <= now`: 잔여 100/사용 0, 안전색, `5H --`, 점선 링 |
| UR09 | Stale | 링에 `stroke-dasharray="10 6"`, 외곽 점선 사각형 없음 |
| UR10 | none | 트랙만(진행 호 없음) + 아이콘 + `5H --` |
| UR11 | 깜빡임 OFF 프레임 | 배경 `#0f172a`, 상태색 8px 외곽 테두리, 링·아이콘·시간 유지 |
| UR12 | 대비 | 모든 스타일·구간·OFF에서 텍스트/배경 ≥ 4.5:1 |
| UR13 | 해시 | 같은 입력 같은 해시, 분 단위 미만 변화는 같은 해시 |
| UR15 | Qt6Svg 호환 구조(버그 A 회귀: Stream Deck 7.6.1의 Qt6Svg 6.11.1은 `QTBUG-121981`로 중첩 `<svg>`와 그 하위를 그리지 않음) | 모든 provider·E1/E2/E3·구간·Stale·리셋·none·OFF·창·모드 조합에서 `<svg` 태그 정확히 1개(루트), 허용 요소만 사용, `<defs>`는 루트 직속 최대 1개(Gemini만 3 그라데이션), 아이콘은 루트 직속 `<g transform>` 1개 안의 `<path>`(Claude 1·ChatGPT 1·Gemini 4), 모든 `url(#id)`가 루트 `<defs>`의 그라데이션으로 해석됨, 아이콘 `d`는 절대 명령 `M L C A Z`·단일 공백 구분·arc 플래그 독립 토큰·지수 표기 없음이고 공식 path와 끝점·제어점 오차 ≤ 0.001 |

## UB. 경계·설정 (M3)

| ID | 시나리오 | 기대 결과 |
|---|---|---|
| UB01 | 기본값 | 51/20/20, 49/80/80, `blinkEnabled=true` |
| UB02 | 구간 판정 | 잔여: `r>=51` 녹, `20<=r<51` 노, `r<20` 빨. 사용: `u<=49` 녹, `49<u<=80` 노, `u>80` 빨. none은 `none` |
| UB03 | 정규화 | 빈값·NaN→기본, 소수 반올림, 1~99 클램프, 역전 맞바꿈(입력 불변), `S==D` 2색 |
| UB04 | 깜빡임 기준 | 잔여 `r<=remBlinkAt`, 사용 `u>=usedBlinkAt` |
| UB05 | 설정 정규화 | `chatgpt`→`codex`, 알 수 없는 provider→`claude`, `bgStyle` 기본 `e1`, `trafficBg`·`blinkEnabled`는 boolean 또는 `"true"/"false"` |

## UC. 클릭 즉시 갱신 (M3)

| ID | 시나리오 | 기대 결과 |
|---|---|---|
| UC01 | 짧게·길게 누름 | 해당 provider만 `refresh`, 설정 쓰기 없음 |
| UC02 | 동시 갱신 | 같은 provider 동시 2회 → 원본 읽기 1회, 캐시 반영 1회, 같은 결과 |
| UC03 | 시간 초과 | 원본이 멈추면 `timeout` 오류 결과(이전 값 held), 다음 호출은 원본이 끝나기 전 새 읽기를 시작하지 않음 |
| UC04 | 피드백 | 선택 창이 ok/stale/reset이고 오류 없음 → `showOk`, 오류·none → `showAlert` |
| UC05 | 깜빡임 중 클릭 | 순서: 깜빡임 취소 → 정지 프레임 전송 → 갱신 → `showOk`/`showAlert` |
| UC06 | 1초 내 연타 | 강제 재렌더만(갱신·피드백 없음) |

## UA. 깜빡임 상태 머신·스케줄러 (M4)

| ID | 시나리오 | 기대 결과 |
|---|---|---|
| UA01 | 초기 관찰(로드·재시작·willAppear) | 깜빡임 없음 |
| UA02 | 구간 악화 | 녹→노, 노→빨, 녹→빨 각 1회. 같은 주기 같은 구간 재진입·개선은 없음 |
| UA03 | 깜빡임 기준 진입 | 기준 밖→안 처음 1회(주기당). 기준선이 이미 안이면 없음 |
| UA04 | 리셋 완료 | `resetsAt` 증가 + 원본 `used_pct === 0` → 1회. 원본 0.4%(표시 0%)는 없음 |
| UA05 | 리셋 보정 전환 | ok→reset(`resets_at<=now`) 1회. 뒤늦은 새 `resetsAt` 0% 유입은 같은 사건으로 소비 |
| UA06 | 직전이 이미 리셋/0% | 없음 |
| UA07 | 계정 세대 변경 | 기준선 재설정, 없음 |
| UA08 | 설정 해시 변경 | 기준선 재설정, 없음 |
| UA09 | none·null, stale·held | none·null은 기준선을 해제. stale·held 관찰은 기존 기준선 유지, 경보 없음 |
| UA10 | 절전 복귀 | `rebaselineAll()` 후 첫 값 없음 |
| UA11 | `blinkEnabled=false` | 어떤 트리거도 없음 |
| UA12 | 스케줄러 | 프레임 off,on,off,on,off,on(400 ms 간격) 후 정지, 타이머는 깜빡이는 키가 있을 때 1개만, `cancel` 즉시 정리 |
| UA13 | 계정 세대 노출 | `cache.apply` 결과의 심볼로만 전달, JSON 직렬화에 없음 |

## UP. PI·문서·패키징·보안 (M5)

| ID | 시나리오 | 기대 결과 |
|---|---|---|
| UP01 | PI 마크업 | `Claude`/`ChatGPT`(value `codex`)/`Gemini`, `Dark Brand (E1)`/`Vivid Brand (E2)`, 신호등 배경 `Off`/`On`, 경계 6칸 + 깜빡임, 출처 도움말, 인라인 스크립트·원격 참조 없음 |
| UP02 | PI 저장 | `usage.js`는 경계 필드를 `useSettings(…, 0, false)`로 묶고 change/blur/Apply에서만 서명 필드로 1회 저장, `input`은 미리보기만. PI 정규화가 core `sanitizeBands`와 같은 결과 |
| UP03 | 보안 정적 검사 확장 | `ui/*.js`(고정 해시 공급 파일 제외)·통합 스크립트에 네트워크·프로세스·동적 코드 0건 |
| UP04 | 문서 | README·설치 가이드·PLAN: 단일 `.streamDeckPlugin`, Orca 브리지 설치 단계 없음, Claude `statusLine` 신규(동봉 스크립트)·기존 패치(고급) 분리, 비제휴 고지, PowerShell 블록 파싱 0오류 |
| UP05 | 동봉 statusLine | stdin JSON → 한 줄 출력, `rate_limits` 두 창만 기본 덱에 미러, 명시 설정이 기본 덱과 다르면 미러 안 함, 잘못된 입력에도 exit 0 |
| UP06 | 샘플 | E1/E2/E3/OFF/Stale/none SVG가 렌더러 출력과 같음, PNG 배경 픽셀이 SVG 배경과 같음 |

## 보안 경계

- 출하 코드(`core/`, `streamdeck/src/`, `ui/usage.js`, 동봉 statusLine)는 외부 프로세스(`child_process`) 0건·외부 통신 0건입니다(TC-X01·X02·UP03, 패키지는 UX07).
- 쓰기는 동봉 statusLine의 `claude-usage.json` 1개, 폴더 생성은 플러그인의 `%LOCALAPPDATA%\AIStatusDeck` 비재귀 1회뿐입니다(UX05, Z09~Z16·Z22).
- 무설정 모드는 `%LOCALAPPDATA%` 사용자 프로필의 Windows 기본 ACL을 신뢰합니다. ACL 강화는 선택 사항인 `init-deck-dir.ps1`(설치 가이드 고급 A)로 합니다.

## 보존·이관 회귀

- 브리지·프로젝트 전용 항목은 삭제했습니다: `test/deck.test.mjs`(D·R·K05), `test/snapshot.test.mjs`(S01·S02·S05~S12), `test/phase1*.test.mjs`, TC-F08, T08, X03·X06·X07, Z08·Z20·Z24·Z29.
- 공용 항목은 이관했습니다: K01~K04·K06~K08, S03·S04(`readJsonSafe`)는 `test/key-painter.test.mjs`. Z06·Z07·Z16·Z17·Z18·Z25·Z28, F02·F04·F12, X04·X15~X19는 v2 기준으로 고쳐 유지합니다.

## Red 기록

구현 전(테스트·명세만 작성한 상태) `node --test --test-reporter=spec test/usage-only.test.mjs` 결과: **tests 52, pass 2, fail 50, exit 1**.

- 통과 2건: UR12(기존 렌더러에서도 대비 조건 충족), X12(기존 설치 가이드의 PowerShell 블록 파싱).
- 실패 원인: `core/deck-dir.mjs`·`core/usage-bands.mjs`·`core/usage-alert.mjs`·`tools/inspect-pack.mjs` 없음(`ERR_MODULE_NOT_FOUND`), `createUsageRefresher is not a function`, 기존 렌더러의 링·아이콘·하단 텍스트 불일치, 브리지·프로젝트 파일과 스크립트 잔존, manifest·`.gitattributes`·PI·동봉 statusLine·문서·샘플 미반영.

## 버그 A 회귀 기록 (중앙 아이콘 미표시)

- 원인: `core/render.mjs`가 아이콘을 중첩 `<svg x y width height viewBox>`로 감쌌고, Stream Deck 7.6.1의 Qt6Svg 6.11.1은 `QTBUG-121981`(Qt 커밋 `b2d9b36`)로 중첩 `<svg>`와 하위 요소를 건너뜀. 6개 키 모두 메달리온만 표시.
- 수정: 아이콘을 루트 직속 `<g transform="translate(49 33) scale(46/24)">`로 배치, Gemini 그라데이션 `<defs>`를 루트 직속으로 이동, 공식 path는 원본을 보존한 채 렌더 시 절대·공백 구분 형식으로 정규화.
- Red: `node --test test/usage-only.test.mjs` tests 60, pass 56, fail 4(UR02·UR10·UR11·UR15: `<svg` 2개, 아이콘 `<g>` 없음). Green 결과는 작업 보고서에 첨부.
- Qt 실측(수동): Stream Deck 동봉 Qt 6.11.1 `QSvgRenderer`로 샘플을 렌더. 수정 전은 아이콘 영역이 메달리온 단색, 수정 후 3종 아이콘 표시. 아이콘 46px 영역에서 headless Chromium과 평균 차이 ≤ 2.7/255, Gemini 그라데이션 탐침 5점 차이 ≤ 1/255(그라데이션 층 제거 대조군은 17% 픽셀 불일치). `userSpaceOnUse`는 `<g transform>` 안 24×24 아이콘 좌표계로 해석되어 유지.

## Green 기록

구현 후 전체 검증 결과(명령·종료 코드·출력)는 작업 보고서에 첨부합니다.
