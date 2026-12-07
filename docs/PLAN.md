# AI 상태덱 (AI Status Deck) 통합 기획서

- 버전: 1.2 (2026-12-03). 1.0(Claude PM 초안 + Codex 구조·보안 검토 + 미니 UI/UX 보강 + 주인님 확정 5건)에 Phase 0 Part A Codex 1차 리뷰(Blocker 4, Major 6, Minor 2) 보완과 **2차 재검토 잔여 8건(B1~B4, M1·M3·M5·M6) 보완**을 반영했습니다.
- 대상: 로컬 PC(Windows 11), Stream Deck Neo (4×2 = 8키, 144×144 px, Info Bar), Orca 1.4.286, Stream Deck 7.6.1
- 현재 단계: **Phase 0 Part A 최종 보완 및 저장소 검증 완료**. 결과는 `docs/specs/part-a-final/VERIFICATION.md`, 승인 후 설치 절차는 `docs/PART_B_CHECKLIST.md`에 있습니다.

## 1. 목표

Stream Deck Neo 키 7개로 다음 두 가지를 보여 줍니다.

1. Orca 프로젝트 4개의 에이전트 상태: 확인 필요, 실패, 작업중, 완료
2. AI 사용량 3개: Claude Code, Codex, Gemini(Antigravity). 각각 5h/7d 창의 잔여량 %와 리셋까지 남은 시간

모든 처리는 로컬에서만 합니다. 외부 통신은 없고 Orca 인증 토큰도 쓰지 않습니다. Orca 재시작, Stream Deck 절전, 오래된 데이터에도 화면이 틀리게 나오지 않아야 합니다. `ORCA` 네이티브 폴더는 주인님이 관리하고, 이 플러그인은 액션만 제공합니다.

## 2. 주인님 확정 사항 (2026-12-03)

| # | 항목 | 결정 |
|---|---|---|
| 1 | 1차 MVP 범위 | **읽기 전용 표시 MVP**. 브리지 권한은 `workspace:read`와 `agent:read` 2종, 채널은 단방향 `state.json`. 클릭 포커스(`workspace:write`와 파일 inbox)는 2차로 분리 |
| 2 | Claude 사용량 | `statusline-command.js`의 3단 포워딩(화면 표시, ThinkLine, Orca 훅)을 100% 유지하는 조건으로 fail-open 미러 분기를 추가. 원본 수정 전에 diff, 백업, 동등성 테스트부터 준비 |
| 3 | Codex 사용량 | 로컬 세션 로그 `rollout-*.jsonl`의 tail만 사용. `codex app-server` RPC는 제외 |
| 4 | 원격 PC | 1차는 로컬 PC만 지원. 원격 PC는 2차 |
| 5 | 사용량 기본 표시 | **잔여량 %** (예: `63%` 위에 `남음`). 짧게 누르면 5h ↔ 7d, 길게 누르면 잔여량 ↔ 사용량 |

추가 설계 확정 (Codex·미니 검토)

- SDK는 npm `@elgato/streamdeck` 3.x(3.0.5 고정), `manifest.json`은 `SDKVersion: 2`와 `Nodejs.Version: "24"` 조합을 씁니다. `Nodejs`에는 문서에 있는 `Version` 키만 둡니다.
- 금지 권한: `workspace:write`, `terminal:read`, `terminal:send`, `agent:launch`, 그리고 `orca-runtime.json` 접근
- 민감 정보 차단: `credits.balance`, `plan_type`, `session_id`, `transcript_path`, `cwd`, Codex 계정 ID, 에이전트 프롬프트와 메시지 원문, 로컬 경로, 원시 workspace ID, 브랜치, 호스트 오류 메시지 원문

## 3. 아키텍처

```
[로컬 PC의 Orca 데스크톱]
  local.ai-status-bridge (trusted-worker, workspace:read + agent:read, 네트워크 없음)
    workspace.list({ includeStatus: true })  -> hostId 'local' 행과 hostId null 행(이 PC의 프로젝트 그룹 폴더)
    agents.list({ workspaceId })             -> 워크스페이스별 에이전트 상태
    events: agent.status.changed, workspace.created/removed -> 250 ms 디바운스 후 새로고침
    15 s 주기 새로고침 = heartbeat (state.json의 heartbeat_at, 45 s 지나면 만료)
    workspace.list 실패 -> 기록하지 않음 (heartbeat가 늙어 "연결 끊김"으로 보임)
    출력: %LOCALAPPDATA%\AIStatusDeck\state.json (단일 writer, 배타적 임시 파일 -> rename)
    statusBarItems 1개: 워커를 상시 실행 상태로 유지하고 연결 상태를 표시 (오류는 코드만)
    deactivate: 이벤트·명령·핸들러 등록(Disposable) 해제, 타이머 정지, 재활성화 시 이전 세대 정리

[Stream Deck 플러그인 local.ai-status-deck (Node 24, SDK 3.x)]
  state.json 감시: 폴더 fs.watch + 150 ms 디바운스 + 직렬 읽기 + 5 s 폴링 백업 + 감시기 재등록
    프로젝트 키가 보일 때만 감시. 행 단위 검증(잘못된 행만 버림)
  사용량은 원본 3곳을 직접 읽음 (Orca가 꺼져 있어도 동작), 보이는 사용량 키의 공급자만:
    Claude  %LOCALAPPDATA%\AIStatusDeck\claude-usage.json  (statusLine 미러가 기록)
    Codex   <CODEX_HOME 또는 %USERPROFILE%\.codex>\sessions\YYYY\MM\DD\rollout-*.jsonl (tail만)
    Gemini  %USERPROFILE%\.gemini\antigravity-cli\quota-mirror\quota-snapshot.json (local.agy-usage 미러)
  액션: project (×4), usage (×3). Phase 0의 [테스트] render-test는 SVG 유지 확정 뒤 Phase 1에서 제거
  렌더: core/render.mjs가 144 px SVG를 만들고, 렌더 해시가 같으면 setImage를 생략
    setImage가 성공한 뒤에만 해시 기록, 키별 직렬 전송, willDisappear에서 캐시 정리와 키 세대 증가
    (늦게 끝난 이전 세대 전송은 해시를 남기지 않음). 설정 이벤트는 살아 있는 키에만 반영
  타이머: 500 ms 틱은 보이는 "확인필요" 키가 12 s 깜빡임 중일 때만. 그 외에는 heartbeat 만료 시각에 한 번
          사용량은 다음 분 경계 또는 15 s 중 먼저 오는 때. 보이는 사용량 키가 없으면 수집 중단
  Codex 읽기는 전부 비동기(fs.promises): 폴더 열거·메타데이터·tail 읽기가 이벤트 루프를 막지 않음
```

**Phase 0에서 바꾼 설계 (Codex 리뷰: 조건부 승인):** 사용량은 `state.json`에 넣지 않고 Stream Deck 플러그인이 원본 파일을 직접 읽습니다. 조건이었던 직접 읽기 경계(6절)와 공급자별 장애 격리를 이번에 구현했습니다.

- 이유 1: Orca를 꺼도 사용량 키 3개가 계속 갱신됩니다.
- 이유 2: 브리지는 Orca 상태만 다루므로 권한과 데이터 범위가 더 좁아집니다.
- 판정 일치: 오래됨·리셋 판정은 두 플러그인이 같은 순수 함수 `core/usage.mjs`로 계산합니다.

### 3.1 코드 구성

| 경로 | 내용 |
|---|---|
| `core/usage.mjs` | 사용량 정규화와 4상태 판정, 남은 시간·경과 시간 문구 (순수 함수) |
| `core/usage-cache.mjs` | 공급자·창별 마지막 정상값 보존 |
| `core/usage-sources.mjs` | 공급자 3곳 읽기와 장애 격리, 보이는 공급자만 읽기 |
| `core/agy.mjs`, `core/codex.mjs`, `core/claude.mjs` | 공급자별 읽기. 허용 목록 필드만, 한도 안에서 tail만 |
| `core/atomic-file.mjs` | 신뢰 루트 경계, 원자적 writer, 핸들 검증 reader, watcher. **단일 원본** |
| `core/state.mjs` | state.json 판독과 행 검증, heartbeat 15 s / 만료 45 s |
| `core/render.mjs` | 키 SVG, 깜빡임 규칙, FNV-1a 렌더 해시 |
| `core/key-painter.mjs`, `core/deck-scheduler.mjs` | 키 이미지 전송 직렬화, 타이머 결정 (SDK 없이 테스트) |
| `bridge/` | Orca 플러그인 `local.ai-status-bridge`. `src/atomic-file.mjs`는 `tools/sync-bridge-copy.mjs`가 core에서 생성하는 사본(TC-S08이 SHA-256 비교) |
| `integrations/claude-statusline/` | fail-open 미러(ESM, `fs.promises`만), 패치 생성기, 적용 diff |
| `streamdeck/` | Stream Deck 플러그인: manifest, `src/plugin.ts`, PI, 아이콘, 빌드 설정, `vendor.lock.json` |
| `tools/` | 폴더 초기화(`init-deck-dir.ps1`), Part B 적용·롤백(`partb/`), sdpi 고정 검증, 사본 동기화, 샘플 생성 |

## 4. state.json 스키마 (schema 1)

```jsonc
{
  "schema": 1,
  "kind": "ai-status-deck/state",
  "writer": "local.ai-status-bridge",
  "heartbeat_at": "2026-12-03T03:00:00.000Z",   // 15 s마다 갱신, 45 s 지나면 "연결 끊김"
  "bridge": {
    "agents_list_failed": 0,
    "list_truncated": false,       // workspace.list truncated
    "status_truncated": false,     // workspace.list statusTruncated
    "projects_truncated": false,   // 이 PC 행이 64개를 넘어 잘림
    "projects_total": 7
  },
  "projects": [
    {
      "key": "local::ws_<16 hex>",                // 불투명 키 = FNV-1a 64(hostId + workspace.list id)
      "host_id": "local", "kind": "worktree|folder",
      "name": "<표시 이름>", "project": "<프로젝트 이름>|null",   // 경로처럼 보이면 마지막 구성요소만
      "deck_state": "attention|failure|working|done_unread|done|idle|unknown",
      "orca_state": "working|permission|done|active|inactive|null",
      "unread": false,
      "counts": { "working": 1, "attention": 0, "done": 0 },
      "agent_kinds": ["claude"],
      "attention_since": null,
      "last_activity_at": 1796260000000,
      "agents_source": "agents.list|workspace_status|none"
    }
  ]
}
```

- 넣지 않는 것: 원시 workspace ID(폴더 워크스페이스는 경로일 수 있음), 경로, 브랜치, 에이전트 제목(프롬프트일 수 있음), terminalId, sessionId, task, 호스트 오류 메시지
- 읽는 쪽(`core/state.mjs validateProjects`)은 행마다 키 형식(`^local::ws_[0-9a-f]{16}$`), 문자열 길이, 경로·제어 문자, enum, 정수 범위를 검사합니다. 잘못된 행만 버리고 개수를 셉니다. 최대 64행이며 모르는 필드는 버립니다.
- 호스트 분류: Orca 문서상 `hostId: null`은 "이 PC의 프로젝트 그룹 폴더"이므로 로컬로 포함합니다. `ssh:*`, `runtime:*`는 제외합니다.

## 5. 상태 규칙

### 5.1 프로젝트 (deck_state 우선순위)

`attention` > `failure` > `working` > `done_unread` > `done` > `idle`, 그리고 판단 불가 시 `unknown`

- `attention`: 워크스페이스 상태가 `permission`이거나, 에이전트 중 하나라도 `waiting`/`blocked`. 승인과 질문은 합쳐서 "확인필요" 하나로 표시합니다.
- `failure`: `agent.status.changed`에서 `state: done`, `mainAgent.outcome: failure`인 pane을 기억합니다. pane별로 terminalId, sessionId, 시각(`mainAgent.stateStartedAt`)을 함께 저장합니다.
  - 새로고침마다 roster(agents.list)와 대조합니다. 워크스페이스가 사라졌거나, 그 terminal이 roster에 없거나, 같은 pane에 다른 세션이 생겼거나, 실패 후 에이전트가 다시 실행 중이거나, 24시간이 지나면 지웁니다.
  - roster를 못 읽은 워크스페이스는 그대로 둡니다.
- `unknown`("미확인"): 워크스페이스 status가 없고(`statusTruncated` 등) agents.list도 실패한 경우, 또는 PI에 바인딩한 키가 state.json에 없는 경우
- 깜빡임: 확인 필요 상태에 들어간 뒤 12 s 동안 1 Hz(500 ms 켜짐 / 500 ms 꺼짐)로 깜빡이고, 이후에는 고대비 주황(흰 테두리)으로 고정합니다.

| deck_state | 표시 | 배경 |
|---|---|---|
| attention | 확인필요 | #E8590C (깜빡일 때 꺼진 상태 #5C2405, 고정 후 흰 테두리) |
| failure | 실패 | #C92A2A |
| working | 작업중 | #1971C2 |
| done_unread | 완료 | #2F9E44 |
| done | 완료 | #24352A |
| idle | 대기 | #343A40 |
| unknown | 미확인 | #495057 |
| 브리지 끊김 | 이름·상태를 45% 투명도로 흐리게 + "연결 끊김" | #212529 |

### 5.2 AI 사용량 4상태 (창별, `core/usage.mjs`)

| 순서 | 상태 | 조건 | 키 표시 |
|---|---|---|---|
| 1 | 값 없음 | 사용률 없음/숫자 아님, 캡처 시각 없음, 캡처 시각이 현재보다 5분 넘게 미래, 리셋 시각 없음/2020년 이전, 리셋 시각이 창 한도 초과(5h: +6h, 7d: +8일) | `--`, 아래 줄 "값 없음" |
| 2 | 리셋됨·갱신대기 | `resets_at <= now` (오래됨보다 우선) | "리셋됨", 아래 줄 "갱신 대기" |
| 3 | 오래됨 | `now - captured_at`이 5h 창에서 30분, 7d 창에서 6시간 초과 | 값은 45% 투명도, 아래 줄에 **경과 시간** (`31분 전`, `2시간 전`, `3일 전`) |
| 4 | 정상 | 그 외. **사용률 0%(잔여 100%)도 정상**입니다 | `63%` / `남음` / 리셋까지 `2h 15m`, 진행 막대 |

- 잔여량은 `100 - round(used)`. 진행 막대 색: 잔여 25% 이상 초록, 10% 이상 주황, 그 미만 빨강
- **창별 관측 시각:** Claude 미러는 창마다 `captured_at`을 따로 저장합니다(리셋 후 사라진 창을 이어 받을 때 그 창의 원래 시각 유지). Codex는 창마다 가장 새 유효 이벤트를 따로 고르므로 시각도 창별입니다. Gemini 스냅샷은 시각이 하나입니다.
- **마지막 정상값 보존(`core/usage-cache.mjs`):** 읽기 실패(잠금, 회전, 깨진 파일)나 값이 빠진 응답은 저장된 정상값을 지우지 않습니다. 보존된 값도 자기 관측 시각으로 오래됨·리셋 판정을 받습니다. 더 오래된 관측은 더 새 값을 덮지 않습니다. 공급자가 창을 `disabled`로 표시하면 지웁니다.
- **계정 세대:** Codex 결과에는 계정 ID의 비공개 해시(심볼 속성, JSON·키 목록에 나오지 않음)가 붙습니다. 이 값이 바뀌거나 `account_unverified`가 오면 캐시는 그 공급자의 5h·7d 두 창을 **즉시 함께** 버립니다. 다른 계정의 값이 보존값으로 남지 않습니다.

## 6. 파일 경계와 채널 안전 규칙

### 6.1 운영 루트와 파일 시스템 접근

| 역할 | 승인 디렉터리 | 용도 |
|---|---|---|
| `deck` | 덱 출력 폴더 | `state.json`, `claude-usage.json`, watcher |
| `claude` | Claude의 상태줄 스크립트 폴더 | 미러 코드 |
| `codex` | Codex 프로필 폴더 | `sessions` 아래 rollout |
| `gemini` | Antigravity 미러 폴더 | `quota-snapshot.json` |

설치의 `-PrepareRoots`는 로컬 고정 드라이브, 재분석 지점, 루트 ACL을 확인하고 역할별 볼륨 GUID 경로를 발행합니다. 런타임은 `AI_STATUS_DECK_LOCAL_ROOTS`가 있으면 그 `schema: 1`과 해당 역할의 볼륨 경로만 사용하고, 값이 손상되면 해당 역할을 거부합니다(fail-closed). 변수가 없거나 공백이면 무설정 기본 경로(`%LOCALAPPDATA%\AIStatusDeck`, `%USERPROFILE%\.claude`·`.codex`·`.gemini\antigravity-cli\quota-mirror`)를 쓰며, 같은 경계 검사를 통과해야 합니다(TC-Z01~Z08). Orca 워커는 이 변수를 전달받지 못하므로 브리지는 항상 기본 덱 경로를 씁니다. 그래서 `deck`은 운영에서 항상 `%LOCALAPPDATA%\AIStatusDeck` 하나입니다. 명시 설정의 `deck`이 기본 경로와 다르면 브리지·Stream Deck·Claude 미러 읽기 모두 거부하고(`deck_not_default`, TC-Z25), `deck-env.ps1`은 실제 User 저장소에서 다른 `-Path`를 거부합니다(exit 40 `custom_deck_unsupported`, TC-T32).

드라이브 문자 경로는 대상에 접근하기 전에 Windows 시스템 드라이브인지 확인합니다. `SystemDrive`·`SystemRoot`·`windir` 중 있는 값들이 같은 문자를 가리켜야 하며, 다른 드라이브 문자는 `drive_not_fixed`로 거부합니다. 대상 드라이브 루트를 열기 전에 `SystemRoot` 또는 `windir`의 볼륨 일련번호를 구합니다. 근거가 없거나 일련번호를 구할 수 없으면 `system_drive_unknown`으로 거부합니다. 대상 드라이브 루트의 일련번호가 같아야 나머지 상위 폴더를 확인합니다(TC-Z18~Z21, Z28). 고급 A의 볼륨 GUID 경로는 설치 단계에서 `Fixed`를 확인합니다. UNC, 허용되지 않은 장치 경로와 상대 구간은 파일 시스템 호출 전에 거부됩니다(TC-F12, T15).

볼륨부터 아래 구성요소를 순서대로 확인하여 정션·심볼릭 링크를 거부합니다. 열린 파일의 일반 파일 여부, 파일 ID, 볼륨, 읽기 한도를 검증하며, watcher 재등록에도 같은 경계를 적용합니다(TC-F05, F08, F10).

### 6.2 쓰기 주체와 권한

설치 시 덱 폴더의 기존 소유자와 운영 파일의 소유자·재분석 지점·명시적 쓰기 권한을 검사합니다. 적용과 복구는 DACL에만 적용합니다(TC-T09, T13, T14).

**보안 경계:** 출하 코드는 외부 프로세스(`child_process`) 0건·외부 통신 0건을 유지합니다(TC-X01/X02). Node 내장 API로는 DACL·소유자를 읽을 수 없으므로, 무설정 모드는 Windows `%LOCALAPPDATA%` 사용자 프로필 기본 ACL(현재 사용자·SYSTEM·Administrators)을 신뢰합니다. 추가 ACL 강화를 원하는 환경만 선택적으로 `tools\init-deck-dir.ps1`(고급 A)을 사용합니다.

상위 디렉터리가 검사와 열기 사이에 변경되는 경쟁은 OS ACL과 신뢰된 쓰기 주체에 의존합니다. writer는 첫 시도와 재시도 모두 `rename` 직전에 폴더 ID(볼륨·파일 ID)를 확인합니다. ID가 바뀌면 `changed`로 종료하고 임시 파일을 정리합니다. 임시 파일을 열 때도 폴더와 같은 볼륨인지 확인합니다(TC-Z24, Z29). 상태 파일은 Orca 브리지가, Claude 미러는 상태줄이 씁니다. Codex·Gemini 원본은 각 CLI가 관리합니다.

### 6.3 writer / reader / watcher

- **폴더 생성:** writer(`writeJsonAtomic`)와 Claude 미러는 폴더를 만들지 않습니다(TC-S11, TC-L04). 덱 폴더는 브리지가 안전하게 자동 생성합니다(`ensureTrustedDir`). 무설정 기본 경로 `%LOCALAPPDATA%\AIStatusDeck`(또는 승인된 볼륨 GUID 루트)일 때만, 상위 폴더가 이미 있고 시스템 드라이브·재분석 지점·실제 경로 검사를 통과한 경우에만 비재귀 `mkdir` 1회로 마지막 폴더만 만들고, 만든 직후 재분석 지점과 상위와 같은 볼륨인지 다시 검사한 뒤에만 `state.json`을 씁니다(TC-Z09~Z14, Z22, Z23, B10~B12). 다른 위치는 `create_not_default_root`로 만들지 않습니다. 폴더 권한을 본인 전용 DACL로 더 강화하는 것은 선택 사항이며 `tools\init-deck-dir.ps1 -Apply`(고급 A, PART_B B-0)로 합니다.
- **writer:**
  - `.<name>.<pid>.<rand>.tmp`를 `wx`(배타적)로 만들고, `writeSync` 반환값을 확인하며 모든 바이트를 쓸 때까지 반복합니다. 0바이트 쓰기는 `short_write`로 실패 처리합니다. 그다음 fsync → 닫기 → `rename`합니다.
  - `EPERM`/`EBUSY`/`EACCES`는 최대 5회 재시도하고, 대기 시간을 25 ms × 시도 횟수로 늘립니다.
  - 실패하면 **이 호출이 만든 임시 파일만** 지우고(`wx`가 EEXIST로 실패하면 아무것도 지우지 않음, TC-S10) 이전 파일을 그대로 둡니다.
- **reader:** 6.1의 경계를 거친 뒤, 열린 핸들에서 상한까지만 읽습니다(state 256 KiB, Claude 16 KiB, Gemini 64 KiB). `schema`/`kind`를 검사하고, state.json은 행 단위로 검증합니다.
- **watcher:** 폴더 단위 `fs.watch`, 디바운스 후 직렬 읽기(동시 1개), 내용이 바뀐 경우에만 콜백. 5 s 폴링이 감시기 오류, 폴더 삭제·재생성, 이벤트 유실을 복구합니다.

## 7. Codex rollout tail 규칙 (`core/codex.mjs`)

- 대상 범위: **정확히 8개** 로컬 날짜 폴더(오늘 포함, `i < days`). 폴더당 이름을 최대 512개 읽고, stat 대상은 최대 64개, 목록 작성 시간은 200 ms까지입니다. 각 상한에 걸리면 `capped`에 표시합니다. 이름(시작 시각 포함)의 역순으로 최신부터 봅니다.
- 읽기 한도: 수정 시각 기준 최신 12개 파일, 파일당 tail 4 MiB(256 KiB 단위로 거꾸로), 한 번 갱신할 때 전체 16 MiB. 바뀌지 않은 파일(볼륨+ID+크기+mtime 같음)은 캐시에서 씁니다.
- 줄 처리: 64 KiB(UTF-8 **바이트**) 이하이면서 `"token_count"`와 `"rate_limits"`를 모두 포함하는 줄만 파싱합니다.
  - 한 줄이 64 KiB를 넘는다고 판명되면, 청크 경계를 넘어 그 줄이 시작하는 개행까지 계속 버립니다. 긴 줄의 앞부분만 따로 파싱되는 일이 없습니다(TC-C04).
  - 끝에 개행이 없는 마지막 줄은 기록 중인 줄로 보고 통째로 보류합니다.
- 창 매핑: `window_minutes`로만 매핑합니다(300 → 5h, 10080 → 7d).
- **창별 독립 선택:** 5h와 7d를 각각 가장 새 *유효* 이벤트에서 고릅니다. 유효 조건은 사용률 숫자, 리셋 시각 2020년 이후, 이벤트 시각이 현재+5분 이내, 그리고 리셋 시각이 창 한도 이내(5h: +6시간, 7d: +8일, 현재와 이벤트 시각 기준 모두)입니다. 한도를 넘는 비정상 스냅샷은 후보에서 빠지므로 정상 창을 가리지 못합니다(TC-C12). 비교는 이벤트 자체 시각으로 하고 파일 mtime은 쓰지 않습니다. 한 창만 있는 부분 이벤트나 미래 시각 이벤트가 다른 창을 가리지 않습니다(TC-C05, C07).
- **단일 계정·프로필 고정:**
  - 프로필: 승인한 `codex` 볼륨 경로를 사용합니다. 미완성 계정 헤더나 일시 실패는 캐시하지 않습니다(TC-C14).
  - 계정: 각 rollout 첫 줄 `session_meta.payload.creator_account_id`를 읽습니다. 계정을 밝힌 가장 최신 rollout의 계정(또는 명시한 `accountPin`)으로 고정하고, 다른 계정과 계정 표시가 없는 rollout은 건너뜁니다.
  - 확인할 수 있는 계정이 없으면 `account_unverified`로 처리하고 값을 표시하지 않습니다(TC-C08).
  - 계정 ID는 모듈 밖으로 나가지 않고, 결과에는 건너뛴 개수와 비공개 세대 해시(심볼 속성, 직렬화 안 됨)만 남습니다.
- **비동기 I/O:** 폴더 열거(`opendir`), 메타데이터(`lstat`), 첫 줄·tail 읽기(FileHandle)를 모두 `fs.promises`로 합니다. 16 MiB를 읽는 동안에도 이벤트 루프 최대 공백은 수 ms였습니다(TC-C13).
- 제공자는 독립적으로 조회하며, 결과가 나오면 해당 키를 먼저 갱신합니다. 2초를 넘긴 제공자는 타임아웃으로 처리하고 기존 미완료 요청은 중복 실행하지 않습니다(TC-U11).
- `limit_id`가 `codex`가 아니면 제외합니다. credits, balance, plan_type은 버립니다.

## 8. Claude statusLine 미러 (`integrations/claude-statusline/`)

- 패치는 131줄(헬퍼 블록 130줄과 호출 1줄)을 추가하고 원래 줄을 보존합니다. 미러 모듈은 `~/.claude/ai-status-deck-usage-mirror.mjs`(ESM)입니다.
- 호출 위치: `await Promise.all([printed, orcaP]);` 다음, `process.exit(0)` 전입니다. 화면 줄 출력과 Orca 훅이 끝난 뒤에 실행됩니다(ThinkLine은 출력 전에 끝남). 파싱된 값에서 두 창의 사용률과 리셋 시각만 넘깁니다.
- 시간 격리:
  - 헬퍼는 150 ms 타이머를 먼저 만들고, 작업은 다음 마이크로태스크에서 시작합니다. 경쟁 시작 전 파일 접근은 0건입니다(TC-L12).
  - 승인한 Claude 루트의 열린 핸들을 검증한 뒤 최대 256 KiB를 읽습니다. 패치에 고정한 SHA-256이 일치할 때만 `data:` URL로 로드합니다(TC-L14, L15).
  - 미러 모듈 안에도 `*Sync` 호출이 없습니다(TC-L10). 출력 뒤부터 종료까지 동기 fs 호출 0건, 멈춘 I/O에서 추가 지연 150 ms 남짓을 실측했습니다(TC-L11).
  - 예산이 끝나 프로세스가 중간에 종료되어도 rename이 원자적이라 이전 스냅샷은 그대로입니다. 남은 자기 임시 파일은 다음 실행이 10분 뒤 정리합니다(TC-L13).
- 미러 모듈이 없거나 구문 오류, 로딩 중 throw, 동기 throw, reject, 끝나지 않는 I/O 상황에서 모두 stdout·stderr·종료 코드·포워딩이 원본과 같습니다(TC-L06).
- 기록: 폴더가 있고(만들지 않음) 6.1 경계를 통과할 때만 씁니다. 이전 파일은 같은 핸들에서 16 KiB까지만 읽고(bigint 파일 ID로 동일성 확인), 허용 필드(`used_pct`, `resets_at`, `captured_at`)만으로 창을 다시 만듭니다. 중단된 실행이 남긴 자기 임시 파일은 10분 뒤 정리합니다.
- 패치 생성기: 앵커 3개(`(async () => {`, `let data = {};`, `await Promise.all([printed, orcaP]);`)가 각각 **정확히 1번**, 이 순서로 있어야 합니다. 같은 실경로나 기존 출력 파일로는 쓰지 않습니다. 종료 코드는 0 성공, 2 경로 문제, 3 이미 패치됨, 4 앵커 문제입니다(TC-L07, L08).

## 9. 단계 계획

| 단계 | 내용 | 통과 기준 |
|---|---|---|
| 0 (완료) | 코어 모듈·테스트, 브리지 스파이크, 실데이터 읽기 전용 검증, Part B 준비물 | `docs/VERIFICATION_SPEC.md`의 Phase 0 TC 전부 Pass |
| 0-R (완료, 재검토 대기) | Codex 리뷰 Blocker 4·Major 6·Minor 2 보완 | 회귀 테스트 포함 전체 Pass, Codex 재검토 |
| 0-B (승인 필요) | 폴더 초기화, Claude 미러 적용, SD CLI·의존성 설치, sdpi 고정 다운로드, 오프라인 ①② 기동, Neo 한글 SVG/PNG 육안 확인 | `docs/PART_B_CHECKLIST.md` 항목 전부 기록 |
| 1 | 브리지 MVP 설치, Stream Deck project·usage 액션 빌드, PI datasource | 프로젝트 키 4개가 Orca 사이드바와 10회 대조 중 10회 일치, 상태 전이가 2 s 안에 키에 반영. 사용량이 각 CLI 화면과 ±1%p 이내 |
| 2 | 클릭 포커스(`workspace:write` + 파일 inbox), 원격 PC(CLI 폴링), 승인/질문 구분 검토, Info Bar 요약 | 별도 승인 후 진행 |

## 10. 남은 리스크

`docs/VERIFICATION_SPEC.md`의 "남은 리스크" 절을 참고하세요.
