# AI 상태덱 검증 명세 (Phase 0 ~ 1)

- 작성일: 2026-12-03 (Phase 0 Part A Codex 1차 리뷰 보완, 2차 재검토 잔여 8건 보완 반영)
- 환경: 로컬 PC(Windows 11 Pro), Node 26.13.0, Orca 1.4.286, Stream Deck 7.6.1
- 진행 순서(TDD): 테스트 작성 → **실패 확인** → 구현 → 통과
  - 1차(Phase 0): 구현 전 `node --test test/` exit 1, 11개 중 9개 실패 (`.tmp/red-run.txt`)
  - 2차(리뷰 보완): 회귀·신규 테스트를 먼저 쓰고 실행했습니다. `node --test test/`는 exit 1, 18개 중 15개 실패(누락 export·모듈, `.tmp/red-run-2.txt`)였고, `orca plugin test bridge`도 exit 1(`.tmp/red-run-2-bridge.txt`)이었습니다. 그다음 구현했습니다.
  - 3차(2차 재검토 잔여 8건): 회귀 테스트를 먼저 추가하고 실행했습니다. `node --test test/`는 exit 1, 59개 중 15개 실패(누락 export·모듈, 기존 구현으로는 실패하는 동작, `.tmp/red-run-3.txt`)였고, 그다음 구현했습니다.
  - `.tmp/`는 git에서 제외됩니다.
- 실행 명령:
  - 코어: `node --test --test-reporter=spec test/`
  - 브리지: `orca plugin test bridge`, `orca plugin validate bridge --json`, `orca plugin check bridge --json`
- LIVE 표시가 붙은 TC는 실제 로컬 파일을 **읽기만** 합니다. 테스트 전후로 mtime, 크기, 바이트가 그대로인지 확인합니다.
- Part B 도구(T)는 `.tmp/` 아래 임시 폴더에서만 실행합니다. 실제 `%USERPROFILE%\.claude`나 `%LOCALAPPDATA%`는 건드리지 않습니다.

## Phase 0 테스트 케이스와 결과

### U: 사용량 정규화와 캐시 (`core/usage.mjs`, `core/usage-cache.mjs`)

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| U01 | 사용 37% | ok, 잔여 63%, 리셋 시각 유지 | Pass |
| U02 | 사용 0% | ok, 잔여 100%. "값 없음"으로 처리하지 않음 | Pass |
| U03 | resets_at ≤ now | reset. 오래된 값이어도 reset이 우선 | Pass |
| U04 | 경계값: 5h 30분, 7d 6시간 | 경계값과 같으면 ok, 1 ms만 넘어도 stale. 값은 유지 | Pass |
| U05 | 값 누락, NaN, 문자열, 리셋 1970/0/null, 한도 초과, 캡처 +5분 초과, 캡처 없음, 알 수 없는 창 | none, 사유 코드 포함 | Pass |
| U06 | epoch 초/ms/ISO 변환, clamp, 반올림 | 사용 + 잔여 = 100 | Pass |
| U07 | 남은 시간 포맷 | `4d 10h`, `3d`, `4h 31m`, `2h`, `45m`, `<1m` | Pass |
| U08 | 오래됨 경과 시간 | `31분 전`, `2시간 전`, `47시간 전`, `3일 전`, `방금` | Pass |
| U09 | 캐시: 잠금 오류, 빈 응답, 더 오래된 관측, 잘못된 값, disabled, 공급자 분리 | 마지막 정상값 유지(held) + 자기 시각으로 stale 판정, 새 값만 갱신, disabled는 지움 | Pass |
| U10 | 계정 세대 변경 / `account_unverified` | 5h·7d 두 창을 즉시 함께 버림(held 아님). 세대 키는 표시 결과에 직렬화되지 않음 | Pass |

### F: 신뢰 루트 경계 (`core/atomic-file.mjs`, `core/usage-sources.mjs`) — Blocker 1

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| F01 | `\\server\share`, `//server`, `\\?\UNC\…`, `\\?\C:\`, `\\.\C:\`, `\\.\pipe\`, `C:deck`, 상대, 빈 값, NUL | `unc_path`/`not_absolute`/`invalid_path` | Pass |
| F02 | 위 경로를 루트·대상으로 검사, 읽기, 쓰기 | 파일 시스템 호출 0회(스파이 fs) | Pass |
| F03 | 실경로가 `\\nas\share`로 풀리는 드라이브(매핑 드라이브 모사) | `remote_volume` | Pass |
| F04 | 파일 부모의 두 단계 위 정션, 루트 자체가 정션 경유, 기본 루트, state·Claude·agy reader, writer | 모두 `reparse_point`. 같은 파일의 실경로는 성공 | Pass |
| F05 | 확인과 열기 사이 파일 바꿔치기(파일 ID 불일치), 폴더, 크기 초과, 없음, 루트 밖 | `changed`/`not_file`/`too_large`/`missing`/`outside_root` | Pass |
| F06 | CODEX_HOME·AGY 경로가 UNC, Claude 공급자 예외 | 해당 공급자만 오류(`unapproved_root`/`exception`)·값 없음, 나머지는 정상 | Pass |
| F07 | 보이는 공급자만 | codex 키만 있으면 codex만 읽음 | Pass |
| F08 | `watchJson`: 정션 경유 폴더, 원격(실경로 UNC) 폴더, 정상 폴더 | 앞의 둘은 `fs.watch`를 한 번도 만들지 않음(폴링으로 재등록 시도 중에도), 정상 폴더는 검사 뒤에만 감시 | Pass |
| F09 | 최초 접근 순서 | `realpath` 전에 드라이브 루트부터 루트까지 `lstat`만, 그 순서대로 | Pass |
| F10 | 파일 ID 0(동기·비동기) | `file_id_unavailable`로 거부, 같은 파일로 보지 않음 | Pass |
| F11 | 비동기 경계 | 동기판과 같은 판정(정상, 크기 초과, UNC는 fs 호출 0회, 정션) | Pass |

### A: Gemini (`core/agy.mjs`)

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| A01 | gemini-5h, gemini-weekly, 3p-*, gemini-pro 혼합 | Gemini 두 창만 매핑 | Pass |
| A02 | 리셋 1970, disabled, schema 2, 깨진 JSON, 파일 없음 | none, 오류 코드, 예외 없음 | Pass |
| A03 | **LIVE** 실제 agy 스냅샷 | 파싱 성공, 파일 바이트 그대로, 민감 키 없음 | Pass (실측: 5h reset·갱신 대기, 7d stale·74% 남음) |

### C: Codex (`core/codex.mjs`) — Blocker 1, Major 1

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| C01 | token_count 한 줄, UTF-8로 64 KiB를 넘는 한글 줄 | 허용 필드만 추출. 줄 상한은 바이트 기준 | Pass |
| C02 | primary/secondary 뒤바뀜, 60분 창, 다른 limit_id | window_minutes 기준 매핑 | Pass |
| C03 | 미완결 마지막 줄(청크보다 긴 경우 포함) | 통째로 보류(`pendingTail`), 직전 완결 줄 사용 | Pass |
| C04 | maxBytes 16 KiB, 7바이트 청크, 앞부분이 완전한 JSON인 80 KiB 줄(1/4/64 KiB 청크) | 상한 준수. 긴 줄은 시작 개행까지 계속 폐기하고 앞부분을 따로 파싱하지 않음 | Pass |
| C05 | 부분 이벤트(7d만), 미래 시각 이벤트 | 창별 독립 선택, 미래 이벤트 무시, 창별 관측 시각 | Pass |
| C06 | 0·1·7·8일 전 폴더, 항목·후보·시간 상한 | 정확히 8개 폴더(8일 전 제외), 각 상한 시 `capped` 표시 | Pass |
| C07 | 최신 파일은 7d만, 5h는 이전 파일, mtime이 미래인 파일 | 이벤트 시각으로 창별 병합, mtime 조기 종료 없음 | Pass |
| C08 | 계정 A(최신)·B·계정 표시 없음 혼합 / 계정 표시 없는 것만 | A만 사용, `skipped_other 1`·`unverified 1` / `account_unverified`·값 없음. 계정 ID는 결과에 없고, 세대 해시는 심볼 속성으로만 있음 | Pass |
| C09 | 날짜 폴더가 정션, sessions 폴더가 정션 | 그 폴더 무시 / `reparse_point` | Pass |
| C10 | 같은 파일 두 번째 조회(캐시) | 0바이트 읽기 | Pass |
| C12 | 최신 이벤트의 리셋이 5h +10시간 / 7d +20일 | 후보에서 제외, 이전 정상 이벤트 선택 | Pass |
| C13 | 2 MiB × 8개 파일, 예산 16 MiB | 예산 이내, 읽는 동안 타이머가 계속 실행(이벤트 루프 최대 공백 측정) | Pass (실측: 16 MiB, 8개 파일, 59 ms, 최대 공백 6 ms) |
| C11 | **LIVE** 실제 rollout | 16 MiB 예산 안, 민감 키·경로 값 없음, 파일 그대로 | Pass (실측: 파일 2개, 512 KiB, 계정 고정 newest·건너뜀 0, 5h stale·89% 남음, 7d ok·97% 남음) |

### L: Claude (`core/claude.mjs`, `integrations/claude-statusline/`) — Blocker 2, 4, Major 6

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| L01 | rate_limits(epoch 초) | 5h/7d로 변환, 없으면 null | Pass |
| L02 | 파싱된 객체로 미러 기록 | 허용 필드만, 창별 `captured_at`, 임시 파일 없음 | Pass |
| L03 | 60초 안 같은 값 / 리셋 후 창 사라짐 + 이전 파일에 잡필드 | `unchanged` / 허용 필드로만 재구성, 이어 받은 창은 자기 시각 유지 | Pass |
| L04 | 깨진 입력, 폴더 없음, UNC·상대·드라이브 상대, 원격 드라이브, 대상이 폴더, 40 KiB 이전 파일, 디스크 풀(ENOSPC), 느린 rename | 각각 사유 반환. 폴더를 만들지 않음, UNC는 fs 호출 0회, 임시 파일 정리, `budget_exceeded` | Pass |
| L05 | 원본과 패치본을 가짜 HOME에서 3회씩 실행 | stdout·stderr·exit 동일, ThinkLine·Orca에 같은 stdin, 미러는 두 포워딩이 끝난 뒤 파싱된 객체를 받음 | Pass |
| L06 | 폴더 없음, 경로가 파일로 막힘, 대상 잠김, 모듈 구문 오류, 로딩 중 throw, reject, 동기 throw, 끝나지 않는 I/O, 모듈 파일 없음 | 9가지 모두 L05와 같은 동등성 | Pass |
| L07 | 패치 생성기 | 추가 131줄, 원래 줄 순서 그대로, 호출은 출력·포워딩 대기 뒤·exit 전, 멱등. 앵커 없음·중복·순서 뒤바뀜·이름 충돌은 거부 | Pass |
| L08 | 패치 CLI | 같은 실경로(대소문자·상대 경로 포함)·기존 출력 거부 exit 2, 이미 패치됨 exit 3, 앵커 실패 exit 4, 입력 불변 | Pass |
| L09 | 커밋된 `.patch` | 생성 결과와 같은 추가 줄, 삭제 0줄 | Pass |
| L10 | 미러 모듈 정적 검사 | console·stdout/stderr·`require`·`*Sync` 호출 없음, import는 `node:fs`/`node:os`/`node:path`만 | Pass |
| L11 | 출력 플러시(T0)와 종료(T1) 사이 시간, 그 사이 동기 fs 호출 수 | 멈춘 I/O에서도 150 ms 예산만큼만 추가, 모듈 없으면 거의 0, 동기 fs 호출 0건 | Pass |
| L12 | 패치 헬퍼 정적 검사 | 타이머 생성이 첫 파일 접근보다 앞, 작업은 `.then(` 안, `*Sync`·`require` 없음 | Pass |
| L13 | 예산 초과로 쓰는 중 강제 종료(별도 프로세스, rename 멈춤 후 exit) | 이전 스냅샷 바이트 그대로, 남은 임시 파일은 다음 실행이 10분 뒤 정리(최근 임시 파일은 유지) | Pass |

L05·L06 실행 방식:
- 원본과 패치본을 각각 3회 실행하고, 매 실행의 출력을 바이트 단위로 비교합니다(재시도 없음).
- 테스트용 사본 두 개에서만 statusline 자체 안전 타이머(hard deadline 2.5 s, ThinkLine 1.8 s, Orca 대기 1.5 s)를 **똑같이** 늘립니다. 부하가 큰 PC에서 어느 쪽도 스스로 잘리지 않게 하려는 것이고, 실행 경로는 양쪽이 같습니다.
- 프로세스 간 실행 시간 비교(가장 빠른 값끼리, 예산 150 ms + 여유 1500 ms)는 대략적인 확인일 뿐입니다. 패치가 출력 뒤에 더하는 정확한 시간은 L11이 프로세스 안에서 측정합니다(실측: 멈춘 I/O 158 ms, 느린 I/O 152 ms, 실제 미러 20 ms, 모듈 없음 1 ms, 출력 뒤 동기 fs 호출 0건).

### S: 스냅샷 채널 (`core/atomic-file.mjs`, `core/state.mjs`) — Major 3, 5

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| S01 | 쓰고 다시 읽기, 덮어쓰기 | 값 일치, 임시 파일 없음 | Pass |
| S02 | rename EBUSY/EPERM 2회 / 계속 / ENOSPC | 재시도 후 성공 / 이전 파일 보존 / 재시도 안 함 | Pass |
| S03 | 크기 초과(핸들), 깨진 JSON, schema·kind 불일치, 배열, 없음, 쓰기 크기 초과 | 각 오류 코드 | Pass |
| S04 | 정션 경유 읽기·쓰기, 파일 symlink | `reparse_point` | Pass (파일 symlink는 개발자 모드가 꺼져 있어 생략) |
| S05 | 폴더 없음 → 생성 → 8번 쓰기 → 삭제 → 재생성 | 디바운스, 동시 읽기 1개, 복구 | Pass |
| S06 | 700 ms 동시 쓰기·읽기 | 잘린 읽기 0회 | Pass |
| S07 | heartbeat 44 s / 46 s / 미래 10분 / 없음 | 연결됨 / 만료 / 시간 역행 / missing | Pass |
| S08 | 브리지 사본 | `tools/sync-bridge-copy.mjs --check` exit 0, SHA-256 동일 | Pass |
| S09 | `writeSync`가 7바이트씩만 씀 / 0바이트 | 전체 기록 / `short_write`, 임시 파일 없음, 이전 파일 유지 | Pass |
| S10 | `wx` 생성이 EEXIST | 아무 파일도 지우지 않음 | Pass |
| S11 | 출력 폴더 없음 | `missing`, 폴더를 만들지 않음 | Pass |
| S12 | 잘못된 행 15종(null, 경로 키·이름, UNC, 제어 문자, enum, 음수·소수, 타입), 80행 | 행 단위로 버리고 개수 집계, 모르는 필드 제거, 64행 상한 | Pass |

### D, R, K: 덱 상태, 렌더, 키 전송·타이머 — Major 2, 4, 5

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| D01 | 우선순위 | attention > failure > working > done_unread > done > idle | Pass |
| D02 | permission / blocked / waiting | 모두 attention | Pass |
| D03 | local, null(폴더), runtime, ssh 혼합, 경로형 id·이름 | local+null만, 불투명 키, workspace_id·branch 없음, 경로형 이름은 마지막 구성요소, reader 검증 통과 | Pass |
| D04 | 깜빡임 | 0~12 s 500 ms 단위, 12 s부터 고정 | Pass |
| D05 | status·roster 없음, 70행, truncated·statusTruncated | `unknown`(`agents_source: none`), 64행, 절단 플래그 | Pass |
| D06 | 실패 7종(유지, pane 닫힘, 새 세션, 재실행, 워크스페이스 삭제, roster 미확인, 24시간 경과) | 유지 2건만 남음 | Pass |
| D07 | heartbeat 상수 | 브리지와 SD reader 모두 15 s / 45 s | Pass |
| R01 | 프로젝트 키 SVG | 144 viewBox, 이스케이프, 한글, 색, 연결 끊김 | Pass |
| R02 | 렌더 해시 | 15~20 s 같음, 1분 넘으면 다름 | Pass |
| R03 | 사용량 4상태 | `63%`/`남음`/`2h`, `리셋됨`, `31분 전`(흐리게), `--` | Pass |
| R04 | 사용량 키 SVG | `Codex 5h`, opacity 0.45 | Pass |
| R05 | 2시간 지난 값, unknown 키 | `2시간 전`, `미확인` | Pass |
| K01 | setImage 실패 후 성공 | 실패 시 해시 미기록 → 재전송, 성공 후 같은 해시 생략 | Pass |
| K02 | 한 키에 4번 동시 paint | 동시 전송 1개, 마지막 이미지 표시 | Pass |
| K03 | willDisappear 후 재등장 | 캐시 정리, 다시 전송 | Pass |
| K04 | 직렬 실행기 5연속 호출 + 첫 실행 오류 | 동시 실행 0, 최대 2회로 합침, 오류는 콜백으로만 | Pass |
| K05 | 깜빡임 중 / 고정 / 보이는 키 없음 / 깜빡임 끝 직전 | ≤500 ms 틱 / heartbeat 만료 시각 / 타이머 없음 / 경계까지 | Pass |
| K06 | 보이는 사용량 키 | 해당 공급자만, 없으면 수집 안 함, 분 경계 또는 15 s | Pass |
| K07 | 전송 중 `forget()` 후 늦게 완료 | 이전 세대 완료는 해시를 기록하지 않음, 다시 나타난 키는 재전송 | Pass |
| K08 | `onDidReceiveSettings` | 살아 있는 handle이 있는 키만 갱신(project·usage 둘 다) | Pass |

### B: 브리지 플러그인 (`orca plugin test bridge`, mock host) — Major 4

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| B01 | `orca plugin validate` / `check` | valid, errors 0, 권한 2종 | Pass (exit 0 / exit 0) |
| B02 | 활성화 | 로컬 2행, 불투명 키, 경로·브랜치·제목·세션 없음, 상태바 `◧ Deck 2`/accent, 새로고침 주기 = 15 s | Pass |
| B03 | waiting → failure 이벤트 | attention(warning), failure. 실패 기록에 terminal·session·시각 | Pass |
| B04 | agents.list 거부(메시지에 경로 포함), status 없는 행 | workspace status 대체, status도 없으면 unknown. 툴팁·로그에 메시지 원문 없음 | Pass |
| B05 | 출력 폴더 없음, deactivate | dry run(폴더 안 만듦), 타이머 해제 | Pass |
| B06 | 실패 pane이 roster에서 사라짐 | 다음 새로고침에서 failure 해제 | Pass |
| B07 | deactivate 직전 이벤트 | 등록 Disposable 4개 이상 해제, 디바운스 후에도 기록·호출 없음 | Pass |
| B08 | workspace.list 실패 | state.json 그대로(heartbeat 갱신 안 함), `◧ Deck !`/danger, 코드만 표시 | Pass |
| B09 | truncated·statusTruncated | state.json `bridge`에 반영 | Pass |

### T: Part B 도구 (`.tmp/` 안에서만) — Blocker 3, 4, Major 3

| TC | 시나리오 | 기대 결과 | 결과 |
|---|---|---|---|
| T01 | 적용 스크립트: 틀린 해시 / dry run | exit 10, staging 안 만듦 / 대상 불변, diff exit 1, 추가만, `node --check` 0 | Pass |
| T02 | `-Apply` → 재적용 → 롤백 → 재롤백 | 고유 staging(같은 볼륨), 백업 2개, 전체 해시 manifest, 원자적 교체 / 재적용 exit 10 / 기존 미러 모듈은 백업으로 복구 / no-op | Pass |
| T03 | 적용 후 주인님이 파일 수정 / 미러가 없던 경우 | 롤백 exit 20, 수정본 그대로 / 설치한 미러만 제거 | Pass |
| T04 | 폴더 초기화: 확인 / `-Apply` 2회 / 정션 경유 / UNC / 하위 항목이 정션 | 아무것도 안 만듦 / 소유자=사용자, 추가 쓰기 주체 없음, 상속 차단, 멱등 / exit 31 / exit 30 / exit 31 `reparse_point_child` | Pass |
| T05 | sdpi 고정 검증 | 크기+blob SHA-1이 다르면 거부, `--record`로 SHA-256 기록, 변조 시 `--check` 실패 | Pass |
| T06 | 저장소 고정값 | v4.0.1 커밋 고정 URL과 blob, `prebuild` 없음, `build`·`watch` 본문이 `vendor-sdpi.mjs --check &&`로 시작, 모든 의존성 정확 버전, `.npmrc` ignore-scripts·save-exact | Pass |
| T06b | 임시 복사본에서 `npm run build --ignore-scripts=true`: PI 파일 없음 / 변조 | 둘 다 rollup 전에 vendor 관문에서 실패 | Pass |
| T07 | Rollup 설정과 관문 | commonjs, node export 조건, `bin/package.json` `{"type":"module"}`, 첫 플러그인 `vendorGate()`. `buildStart` 직접 호출: 없음·변조는 실패, 정상은 통과 | Pass |
| T08 | 사본 동기화 도구 | 차이 있으면 `--check` exit 1, 쓰기 모드로 복구 | Pass |
| T09 | 기존 폴더 + 사용자 파일에 `-Apply` → `-Rollback` / 새 폴더에 `-Apply` → 낯선 파일 → `-Rollback` → 제거 후 `-Rollback` | 파일 유지, 이전 SDDL 기록, 롤백은 ACL만 복원 / exit 36으로 폴더 유지 / 덱 파일만 있을 때 폴더 제거 | Pass |
| T10 | 적용 중 statusline 교체 실패(미러만 설치됨) | exit 16, manifest `applying`, 롤백이 미러 제거·statusline 그대로, state `rolled_back` | Pass |
| T11 | 두 파일 교체 후 마지막 manifest 기록 실패 / 백업 변조 | exit 17, state `applying` / 롤백 exit 22로 아무것도 안 바꿈 → 백업 복구 후 롤백이 두 파일 모두 복원 | Pass |

### X: 정적 보안 (`test/security.test.mjs`) — Major 6, Minor 1, 2

| TC | 기대 결과 | 결과 |
|---|---|---|
| X01 | 배포 소스 + `patch.mjs` + `tools/*.mjs`에 http/https/net/tls/dgram/dns/child_process/fetch/WebSocket/eval/`orca-runtime.json` 없음. `tools/*.ps1`에 Invoke-WebRequest/RestMethod, WebClient, BITS, curl, wget, iex 없음 | Pass |
| X02 | import는 node:fs/path/os(도구와 patch.mjs는 +url/crypto), 상대 경로, `@elgato/streamdeck`만. 코드의 동적 `import()` 금지(문자열 데이터 제외). 예외는 patch.mjs가 출력하는 `data:text/javascript;base64,` 한 건뿐이며 TC-L12가 고정 | Pass |
| X03 | 브리지 권한 정확히 2종, 금지 권한 없음, 의존성 0 | Pass |
| X04 | SD manifest: SDKVersion 2, `Nodejs`는 `Version: "24"`만(Debug 없음), 아이콘 크기(플러그인 256/512, 카테고리 28/56, 목록 20/40, 키 72/144)와 목록 아이콘·키 이미지 분리, 테스트 액션 표시, PI 파일 존재, PI 스크립트는 로컬 파일이거나 `vendor.lock.json`에 고정된 파일, 원격 참조 없음 | Pass |
| X05 | 키·토큰 형태 문자열, 개인 절대 경로, 로컬 계정명 없음 | Pass |
| X06 | Orca가 경로·UNC·`..`를 id/이름으로 넘겨도 state.json 값에 경로 형태 없음 | Pass |
| X07 | heartbeat 15 s가 브리지 코드(`REFRESH_MS = HEARTBEAT_MS`)와 문서에서 일치 | Pass |
| X08 | 패치 줄 수(추가 131줄)가 `.patch`, `patch.mjs`, 문서에서 일치 | Pass |

### O: Orca 실환경 스파이크 (1차 Phase 0, 수동 1회)

| TC | 명령 | 결과 |
|---|---|---|
| O01 | `orca plugin dev load bridge --json` | exit 3 `approval_required`. 요청 권한은 trusted-worker, workspace:read, agent:read |
| O02 | 위 명령에 `--approve ap1-…` 추가 | exit 0, 개발 플러그인으로 로드됨 |
| O03 | `orca plugin dev request local.ai-status-bridge probe --json` | exit 0. `workspace.list` 7행 모두 `hostId: local`, status 7행. `agents.list({ workspaceId })` 7건 성공. deck: idle 3, done 3, working 1. `dry_run_no_folder` |
| O04 | `orca plugin logs local.ai-status-bridge` | probe 로그 1줄 |
| O05 | `orca plugin dev unload local.ai-status-bridge --json` | exit 0, 원래 상태로 복귀 |

O03에서 로컬 Orca 플러그인의 `workspace.list`에 **원격 런타임 워크스페이스가 나오지 않는 것**을 확인했습니다. 2차에서 원격 PC를 연동하려면 `<원격환경>`에 등록된 환경 이름을 넣어 `orca worktree ps --environment <원격환경> --json`을 주기적으로 실행해야 합니다. 이번 보완 후 실환경 재로드는 하지 않았습니다(Part B 승인 범위). 모의 호스트 테스트(B02~B09)로 확인했습니다.

## Phase 0-B (Part B, 주인님 승인 후 실행)

| TC | 내용 | 상태 |
|---|---|---|
| P01 | Claude statusLine stdin에 `rate_limits.*.resets_at`(epoch 초)이 실제로 들어오는지 | 미실행. 체크리스트 B-1의 값 비노출 형식 확인 명령으로 확인 |
| P02 | 패치 적용 후 실제 Claude 세션 상태줄·ThinkLine·Orca 사용량 미터가 그대로인지 | 미실행 |
| P03 | 오프라인 Node 24 기동: ① 런타임 없는 깨끗한 상태의 완전 오프라인 첫 실행, ② 준비 완료 후 오프라인 재시작 | 미실행. 두 경우를 따로 기록 |
| P04 | Neo 실기기 한글 SVG와 PNG 비교 | 미실행. 샘플 준비됨 |
| P05 | `waiting` 상태를 실제로 발생시켰을 때 2 s 안에 키에 반영되는지 | 미실행 (Phase 1) |
| P06 | `npm run typecheck`·`npm run build`·`streamdeck validate` | 미실행 (의존성 미설치) |

## Phase 1 진입 시 추가 TC (예정)

- Stream Deck 액션 빌드와 연결(willAppear/keyUp, 10 Hz 이하 갱신)
- PI datasource(projects)와 슬롯 바인딩(불투명 키), 프로젝트가 사라졌을 때 "미확인" 표시
- 절전 복귀(`systemDidWakeUp`), 장치 재연결, Orca 재시작 후 복구
- 상태 전이 2 s 이내 반영, Orca 사이드바와 10회 대조

## 남은 리스크

1. **`waiting`/`blocked` 실관측 전:** 실제 승인·질문 상태가 `agents.list`와 이벤트에 어떻게 나오는지는 아직 보지 못했습니다(P05).
2. **Claude `resets_at` 실측 전:** 미러를 적용해야 확인할 수 있습니다(P01). 값이 없으면 Claude 창은 "값 없음"으로 표시됩니다.
3. **Stream Deck 플러그인 미빌드** (`watchJson`·Codex 비동기화·키 세대는 core에서 테스트함): `src/plugin.ts`는 의존성을 설치하지 않아 타입 검사와 번들을 하지 않았습니다(P06).
   - 타이밍·전송 로직은 SDK 없는 core 모듈로 옮겨 테스트했습니다(K01~K06).
   - SDK 3.x의 데코레이터·`isKey()`·`onSystemDidWakeUp` API, `ws` 번들은 설치 후 확인해야 합니다.
4. **남는 TOCTOU와 드라이브 종류:**
   - 상위 폴더를 확인과 열기 사이에 정션으로 바꿔치기하는 경쟁은 Node만으로 완전히 막을 수 없습니다. 전제는 사용자 전용 DACL과 정해진 쓰기 주체입니다(PLAN 6.2). 파일 자체의 바꿔치기는 bigint 파일 ID로 잡고, 파일 ID가 없는 볼륨은 거부합니다.
   - 드라이브 종류는 I/O 전에 알 수 없습니다. 운영 루트는 설치 시 `init-deck-dir.ps1`이 고정 드라이브로 검증합니다. 매핑 드라이브는 실경로(UNC) 비교로 거부하지만, 사용자가 환경 변수로 그런 경로를 직접 지정하면 드라이브 루트 `lstat` 한 번은 네트워크 I/O가 될 수 있습니다.
5. **Codex 계정 고정의 기준:** "계정을 밝힌 가장 최신 rollout"의 계정을 씁니다. 계정을 바꾼 직후 새 계정으로 Codex를 한 번도 쓰지 않았다면 이전 계정 값이 오래됨으로 보입니다. 계정 표시가 없는 옛 CLI rollout은 쓰지 않습니다. 실측에서는 최근 2개 파일 모두 계정 표시가 있었습니다.
6. **오래된 값이 흔함:** Gemini와 Codex는 해당 CLI를 쓰는 동안에만 갱신되므로 실측에서도 5h가 오래됨·리셋이었습니다. 이제 경과 시간(`N분 전`)을 함께 보여 줍니다.
7. **SDKVersion 2 선택:** Elgato는 3을 권장합니다. Neo Info Bar 제약은 Phase 1에서 확인합니다.
8. **파일 symlink 검사:** 개발자 모드가 꺼져 있어 테스트에서 파일 symlink를 만들 수 없었습니다. 정션은 확인했고, 파일 symlink도 같은 lstat 경로와 bigint 파일 ID 검사를 거칩니다.
9. **동등성 테스트 시간 변동:** 다른 프로그램(게임 등)이 CPU를 많이 쓰면 statusline 1회 실행이 0.6~4.6 s로 흔들리고, 원본·패치본 모두 2.5 s hard deadline에 걸려 출력 없이 끝나기도 했습니다. 그래서 테스트 사본 양쪽의 타이머를 똑같이 늘렸고, 정확한 추가 지연은 L11로 측정합니다. 실제 설치본의 타이머는 그대로입니다.
10. **sdpi-components 고정 방식:** npm에는 v4 패키지가 없어 GitHub 태그 v4.0.1의 커밋 고정 URL과 git blob 해시로 고정했습니다. SHA-256은 Part B에서 받은 뒤 기록합니다.
11. **미러 모듈 로딩 방식:** Node 26의 파일 모듈 로더는 소스를 동기로 읽어서, 승인 파일을 열린 핸들에서 최대 256 KiB까지 읽고 고정 SHA-256과 일치할 때 `data:` URL로 import합니다. 미러 모듈이 `node:` 내장 외의 모듈을 import하게 바뀌면 이 방식이 깨지므로 L10이 import 목록을 고정합니다.

최종 보완 사례는 [Part A 최종 보완 검증](specs/part-a-final/VERIFICATION.md)에 기록합니다.
