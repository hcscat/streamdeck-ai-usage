# AI 상태덱 Phase 1 검증 명세 (읽기 전용 7키 MVP)

- 근거: Phase 0 Part B 실기기 피드백 3건(Stale 어두움, 잔여량 배경색, 프로젝트 수동 키 입력)과 B-2 실측 사소 이슈
- 순서(TDD): 아래 TC를 테스트로 먼저 추가 → `node --test test/` 실패 확인(`.tmp/phase1-red-run.txt`) → 구현 → 전체 통과
- 외부 환경(사용자 환경변수, Orca 설치 플러그인, Claude `statusline-command.js`, git 커밋)은 바꾸지 않습니다. 환경변수 스크립트는 `.tmp/` 아래 모의 저장소 파일로만 실행합니다.

## R: AI 사용량 키 배경색과 Stale 시인성 (`core/render.mjs`)

| TC | 시나리오 | 기대 결과 |
|---|---|---|
| R06 | (변경: 맨 아래 "색 구간 변경" 51 / 20 기준이 대체) 잔여 100·70 / 69·30 / 29·0% | 배경 녹색 `#1B7A43`+흰 글씨 / 노랑 `#EAB308`+`#111827` 글씨 / 빨강 `#C92A2A`+흰 글씨. 노랑 배경에 흰 글씨 없음 |
| R07 | `사용 %` 모드(사용 80% = 잔여 20%) | 배경은 잔여량 기준(빨강). 큰 숫자만 `80%`·`사용` |
| R08 | 리셋됨 · 갱신 대기 / 값 없음(--) | 중립 진회색 배경. 녹·노·빨 배경색 미사용, 게이지 없음 |
| R09 | Stale(31분 전) | `opacity` 흐림 없음. 배경·글씨 색은 정상 값과 동일. 점선 테두리(`stroke-dasharray`)와 하단 `N분 전`으로만 구분 |
| R10 | 게이지·대비 | 트랙은 반투명(`fill-opacity`), 채움은 불투명, 높이 ≥ 8. 글씨/배경 대비 ≥ 4.5:1, 채움/배경 대비 ≥ 3:1 (WCAG 상대 휘도) |
| R04 (변경) | 기존 "Stale은 흐리게(0.45)" | 피드백 1에 따라 "흐림 없음 + 점선 표식"으로 기대값 변경. R03의 `dim`은 `stale` 플래그로 대체 |

## I: 프로젝트 선택기 (`core/project-settings.mjs`, `ui/project.html`, `src/plugin.ts`)

| TC | 시나리오 | 기대 결과 |
|---|---|---|
| I01 | 연결됨, 프로젝트 3개 | 항목 `{label: name, value: local::ws_…}`가 이름순. 경로·원시 id 없음 |
| I02 | `state.json` 없음 / 하트비트 만료 | 첫 항목 `Orca 브리지 연결 대기 중...`(disabled, 값 빈 문자열). 만료 시 마지막 목록은 그 아래 유지 |
| I03 | 연결됨, 프로젝트 0개 | `표시할 로컬 프로젝트 없음`(disabled) 1개 |
| I04 | 저장된 키가 목록에 없음 | `목록에 없음` 그룹에 스냅샷 이름(없으면 `이전 선택`)과 저장된 키 |
| I05 | 설정 정규화: 별칭 7자 이상·제어문자·공백, 잘못된 키, 경로형 이름 | 별칭은 앞뒤 공백 제거·최대 6자, 제어문자 제거. 잘못된 키·이름은 버림 |
| I06 | 스냅샷과 키 라벨 | 이름이 바뀌면 새 설정 반환, 같으면 `null`. 라벨 우선순위: 별칭 > 현재 이름 > 스냅샷 > `미지정` |
| I07 | PI 정적 검사 | `sdpi-select setting="projectKey" datasource="getProjects" hot-reload label-setting="projectName"`, 별칭 `maxlength="6"`, 인라인 스크립트·`innerHTML` 없음, 원격 참조 0 |
| I08 | 플러그인 배선(정적) | `onSendToPlugin`이 `getProjects`에 `sendToPropertyInspector({event, items})`로 응답, PI 표시 중 목록이 바뀌면 다시 보냄 |

## T: 사용자 환경변수 영구 등록 (`tools/deck-env.ps1`, 모의 저장소만)

| TC | 시나리오 | 기대 결과 |
|---|---|---|
| T16 | 기본 실행(dry run) | 저장소 무변경, `mode: dry_run`, `would_change`. 출력에 경로 값 없음 |
| T17 | `-Apply` | 기록(이전 값 포함)을 먼저 쓰고 값 저장, 다시 읽어 일치 확인. 같은 값 재적용은 `changed: false`, 기록 추가 없음 |
| T18 | `-Rollback` | 이전 값 복원(원래 없었으면 변수 삭제). 재실행은 `already: true`. 적용 뒤 값이 바뀌었으면 exit 43, 무변경 |
| T19 | 잘못된 설정: 드라이브 문자·UNC 경로, 알 수 없는 키, schema 2, deck 없음, 8 KiB 초과 | exit 40, 저장소 무변경 |
| T20 | 모의 저장소 기록으로 실제 사용자 저장소 롤백 시도 | exit 42(`store_mismatch`). 실제 사용자 환경변수는 테스트 전후 동일 |
| T21 | `-Configuration` 없이 실행 | `init-deck-dir.ps1 -PrepareRoots` 결과(4역할 볼륨 GUID 경로)를 받아 dry run |

## X: 정리·문서 (`manifest.json`, `docs/`)

| TC | 시나리오 | 기대 결과 |
|---|---|---|
| X04 (변경) | 매니페스트 액션 | 정식 액션 2종(`프로젝트 상태`, `AI 사용량`)만. `render-test` 액션·코드·이미지 없음 |
| X09 | 체크리스트 CLI 명령 | `streamdeck --version` 없음, `streamdeck -v` 사용 |
| X10 | `docs/PHASE1_SETUP.md` | 4단계(환경변수 dry run→`-Apply`, 브리지 설치, 리빌드·`streamdeck restart local.ai-status-deck`, Neo 드롭다운 확인)와 각 롤백. 개인 절대 경로 없음(X05) |

## L07 (기존 실패 정정)

실제 `statusline-command.js`가 B-1에서 이미 패치되어, 원본에 패치를 다시 적용하던 TC-L07이 환경 때문에 실패했습니다. 실제 파일이 이미 패치된 경우에는 "다시 적용해도 바뀌지 않음(멱등)"만 확인하도록 바꿉니다. 합성 원본에 대한 기존 단언은 그대로 둡니다.

## 빌드 검증 (테스트 외)

- `streamdeck/`: `npm run typecheck` 에러 0(`@types/node` 24.19.2 고정, `render.mjs` JSDoc `usage: object | null`, `unhandledRejection` 인자 `unknown`), `npm run build`, `streamdeck validate local.ai-status-deck.sdPlugin`
- `orca plugin test bridge`, `orca plugin validate bridge --json`, `orca plugin check bridge --json`, `node tools/sync-bridge-copy.mjs --check`

## Codex 1차 리뷰 보완 (BLOCKED: Blocker 2 · Major 6 · Minor 2)

| TC | 지적 | 시나리오 | 기대 결과 |
|---|---|---|---|
| X11 | B1 | 임시 저장소에서 `core.autocrlf=true`로 `ui/sdpi-components.js`를 다시 체크아웃(`git checkout-index`, 커밋 없음) | `.gitattributes`(`ui/` 안, `-text`)가 있으면 바이트가 그대로라 `vendor-sdpi --check` exit 0. 규칙이 없으면 같은 절차에서 실패(대조군) |
| X12 | B2 | `docs/PHASE1_SETUP.md`의 모든 `powershell` 코드 블록 | `Parser.ParseInput` 구문 오류 0건. `<…>` 자리표시자를 따옴표 없이 쓰지 않음 |
| X13 | M6 | 같은 블록의 외부 명령(`&`, `orca`, `npm`, `streamdeck`) | 각 줄에 `$LASTEXITCODE` 가드. 승인 사전 조회는 3, 나머지는 0만 통과. 롤백에 작업 트리를 덮어쓰는 `git checkout`이 없고, 백업 폴더를 링크하는 절차 사용 |
| T22 | M1 | 실제 User 저장소에서 `-Configuration` 직접 입력 | exit 40 `direct_configuration_not_allowed`. 항상 `-PrepareRoots` 물리·ACL 검증을 거침. `-Configuration`은 `-StoreFile` 모의 저장소에서만 허용 |
| T23 | M2 | 기록 폴더·기록 파일 신뢰 경계 | 제3자 쓰기 ACE가 있거나 정션을 거치는 `-RecordDir`은 exit 42 `unsafe_record_dir`. 기록은 새 파일로만 생성. 롤백 시 제3자 쓰기 ACE·16 KiB 초과·스키마 위반 기록은 exit 42 |
| T24 | M2 | 모의 저장소 A의 기록으로 모의 저장소 B 롤백 | exit 42 `store_mismatch`(저장소 식별: User=SID, 파일=정규화 경로 해시) |
| T25 | M3 | 같은 저장소 동시 실행 / 기록 작성 뒤 쓰기 직전 값 변경 | 잠금(named mutex) 대기 시간 초과 시 exit 46 `busy`, 무변경. 직전 재비교에서 바뀌었으면 exit 43 `changed_during_apply`, 외부 값 보존 |
| T26 | M3 | 쓰기 예외 / 검증 읽기 예외 | 표준 `RESULT`(`write_failed`/`verify_failed` + `record`), exit 44, 기록 보존. 그 기록으로 롤백하면 복원(쓰기 전 실패는 `already`) |
| I09 | M4 | PI가 오래된 `projectName`을 쓴 뒤 프로젝트 이름 변경 등 교차 순서 | 설정 쓰기는 PI 단일. 플러그인은 메모리 뷰만 갱신하고 저장된 설정 객체를 바꾸지 않음. `ProjectAction`에 `setSettings` 없음 |
| I10 | M5 | 빠른 키 전환: SDK 현재 PI가 B인데 A 목록 전송 시도, A 전송 중 B로 전환 | A 항목은 B로 보내지 않음(`not_active`). 늦게 끝난 A 전송은 캐시를 갱신하지 않음(`stale`) |
| I11 | M5 | `getProjects` 요청이 `didAppear`보다 먼저 옴 | 요청을 보류했다가 `didAppear` 뒤 반드시 1회 전송 |
| I12 | M5 | 전송 실패 | 캐시 미갱신. 같은 항목도 다음 기회에 다시 전송 |
| T19 (보강) | Minor 1 | 거부 분기별 사유 코드, 개별 루트 1,024자 이하이지만 직렬화가 8,192자 초과 | `unsafe_root:<역할>`, `unknown_key`, `schema`, `no_deck`, `not_an_object`, `too_long`을 각각 단언 |
| R11 | Minor 2 | (변경: 맨 아래 "색 구간 변경"의 19.5 / 50.5 경계가 대체) 원시 잔여 29.5 / 69.5 vs 29.51 / 69.51 | 표시 29%(빨강) / 69%(노랑) vs 30%(노랑) / 70%(녹색). 색은 표시값 기준 |

## Codex 2차 재검토 보완 (잔여 Major 5 · Minor 1)

| TC | 지적 | 시나리오 | 기대 결과 |
|---|---|---|---|
| T23 (보강) | Major 1 | 상위 폴더가 다른 사용자에게 하위 폴더 삭제(DC)를 허용하는 강화된 기록 폴더 / 안전한 기록을 그런 폴더나 제3자 쓰기 폴더로 옮겨 롤백 | 적용은 exit 42 `unsafe_record_dir`(`foreign_parent_writer`). 롤백도 같은 `Test-RecordDir`로 exit 42 `unsafe_record_dir` |
| T27 | Major 1 | 롤백의 기록 읽기 구현 | 한 번 연 핸들(`FileShare.Read`)에서 파일 동일성(볼륨 일련번호+파일 인덱스)·ACL·크기를 확인하고 같은 핸들로 읽음. 확인 뒤 경로로 다시 열어 읽지 않음 |
| T28 | Major 2 | 이전 값이 17,000자라 기록이 16 KiB를 넘음 | 저장 전에 exit 42 `record_too_large`. User 값·기록 폴더 무변경 |
| T25 (변경) | Major 3 | 다른 프로세스가 배타 잠금 파일(`FileShare.None`)을 잡은 상태 | exit 46 `busy`, 무변경. 실행 뒤 잠금 파일이 남지 않음(DeleteOnClose). 잠금은 세션과 무관한 파일(User 저장소는 덱 폴더, 모의 저장소는 파일 옆) |
| T29 | Major 3 | 같은 PowerShell 프로세스에서 적용 → 롤백 → 재적용 / 첫 조회·기록 생성·직전 재조회 예외 | 세 번 모두 exit 0(`finally` 해제). 예외는 표준 `RESULT` exit 44(`read_failed`/`record_failed`, 직전 재조회는 `record` 포함). 값 무변경, 기록 생성 전 실패는 새 기록 없음 |
| I11 (변경) | Major 4 | `didAppear` 전 `getProjects` | 요청은 대상을 정하지 않음(`idle`). `appear` 뒤 배송 |
| I13 | Major 4 | B 표시 중 A의 늦은 요청 | 대상은 B 유지, A 미전송(`unchanged`). 이후 B 목록 변경은 `sent`. A가 다시 표시되면 A 목록 배송 |
| X14 | Major 5 | `PHASE1_SETUP.md` 3단계 롤백 | 커밋 `26a82da`를 `git archive`로 작업 트리 밖에 풀어 빌드·검증(`streamdeck validate`, `render-test` 액션 확인)한 뒤에만 `streamdeck link`. 작업 트리 플러그인 폴더를 백업 대상으로 복사하지 않음. 4단계에 이름 최신값의 지속 범위(메모리에서만) 명시 |

| TC | 최종 회귀 시나리오 | 기대 결과 |
|---|---|---|
| T27 (보강) | Windows 네이티브 파일 정보 레이아웃과 임시 파일 핸들 3개 | 볼륨·파일 인덱스 오프셋은 28/44/48. 같은 파일의 두 핸들은 동일한 ID, 별개 파일은 다른 ID |
| T30 | 기록 경로 선검사 및 허용 로컬 디렉터리에서 기록 누락 | 로컬 경로와 디렉터리 확인이 기록 파일 조회보다 앞섬. 정상 로컬 경로의 누락 파일은 exit 42, 저장소 무변경 |
| T31 | User 잠금 경로를 하나로 두고 서로 다른 덱 경로의 적용·롤백 잠금 진입 | 같은 잠금이 유지되는 동안 두 호출 모두 exit 46, 해제 후 다른 덱 경로에서 진입 가능. 테스트는 저장소 안 임시 잠금만 사용 |
| X14 (보강) | Phase 0 링크 명령 실패 | Phase 1 원래 폴더 재연결·재시작, 오류를 표시해 이후 단계 중단. PowerShell 구문 통과 |

## Z: 무설정(Zero-config) 기본 경로·브리지 폴더 자동 생성

- 근거: Orca 플러그인 호스트는 고정 환경변수 허용 목록(`LOCALAPPDATA`, `USERPROFILE` 등)만 워커에 전달해 `AI_STATUS_DECK_LOCAL_ROOTS`가 브리지에 닿지 않음(연결 끊김의 근본 원인). 일반 사용자가 PowerShell 스크립트·환경변수 등록·재부팅 없이 설치할 수 있게 기본 경로를 도출한다.
- 규칙: `AI_STATUS_DECK_LOCAL_ROOTS`가 미설정(`undefined`)이거나 공백뿐일 때만 기본 경로를 쓴다. 비어 있지 않은 값은 기존처럼 검증하며, 손상·스키마 위반·신뢰 불가 경로면 해당 역할은 `null`(fail-closed, 기본 경로로 폴백 안 함).
- 기본 경로(=`tools/init-deck-dir.ps1` 기본값, `CODEX_HOME`·`AGY_USAGE_MIRROR_DIR`·`AI_STATUS_DECK_DIR`는 읽지 않음): `deck` = `%LOCALAPPDATA%\AIStatusDeck`, `claude` = `%USERPROFILE%\.claude`, `codex` = `%USERPROFILE%\.codex`, `gemini` = `%USERPROFILE%\.gemini\antigravity-cli\quota-mirror`
- 기본 경로도 모든 읽기·쓰기·감시에서 `checkTrustedPath`(로컬 드라이브 문자 경로, UNC·장치 경로 거부, 실제 경로=표기(매핑·`subst` 드라이브 거부), 드라이브 루트부터 재분석 지점 거부)를 통과해야 한다.
- 폴더 생성(`ensureTrustedDir`, 브리지 전용): 대상이 없을 때 직상위 폴더가 이미 있고 `checkTrustedPath`를 통과한 경우에만 `mkdirSync(dir)` 1회(재귀 금지). 생성 직후 대상을 다시 검사한 뒤에만 `state.json`을 쓴다. 실패는 `write_code`로 보고하고 워커는 계속 동작한다. `writeJsonAtomic`은 여전히 폴더를 만들지 않는다(TC-S11 유지).

| TC | 시나리오 | 기대 결과 | 확인 방법 |
|---|---|---|---|
| Z01 | `AI_STATUS_DECK_LOCAL_ROOTS` 미설정 / `'   '`, `LOCALAPPDATA` 있음 | `deck` = `<LOCALAPPDATA>\AIStatusDeck`. `deckLocation`도 같은 값 | `test/zero-config.test.mjs` |
| Z02 | 미설정, `USERPROFILE` 있음, `CODEX_HOME`·`AGY_USAGE_MIRROR_DIR`·`AI_STATUS_DECK_DIR`도 있음 | `claude`/`codex`/`gemini`가 `USERPROFILE` 하위 표준 경로. 다른 변수는 무시 | 같은 파일 |
| Z03 | 미설정, `LOCALAPPDATA` 없음 / `USERPROFILE` 없음 | 해당 역할 `null`. 브리지는 `dry_run_no_folder`(격리 환경) | 같은 파일, TC-B05 |
| Z04 | 값이 있으나 손상: 잘못된 JSON, `null`, `[]`, schema 2, 역할 누락, 드라이브 문자·UNC 경로(Windows), 8 KiB 초과 | 모두 `null`. `LOCALAPPDATA`·`USERPROFILE`이 있어도 기본 경로로 폴백 안 함. 유효한 볼륨 GUID 값은 그대로 사용 | 같은 파일 |
| Z05 | 기본 경로 기준 변수가 위험: UNC, `\?\` 장치, 상대·드라이브 상대(`C:x`), 드라이브 루트, `..` 구간, NUL, 1,024자 초과 | `null`(파일 시스템 호출 없이 어휘 검사로 거부) | 같은 파일 |
| Z06 | 기본 덱 폴더가 정션 / `LOCALAPPDATA` 자체가 정션 | 읽기 `reparse_point`, 감시 등록 안 함 | 같은 파일 |
| Z07 | 미설정 + 임시 `LOCALAPPDATA`·`USERPROFILE`에 `state.json`·`claude-usage.json`·Codex rollout·agy 스냅샷 | `readDeckState` 연결됨, `readAllUsage` 3제공자 모두 값 있음(오류 없음) | 같은 파일 |
| Z08 | `watchJson(localOnly)`에 무설정 기본 덱 경로(드라이브 문자) | 감시·읽기 동작. 승인되지 않은 드라이브 문자 경로는 계속 I/O 없이 `unapproved_root`(TC-F12 유지) | 같은 파일 |
| Z09 | `ensureTrustedDir`: 상위 있음·대상 없음 / 대상 이미 있음 | `{ok, created: true}`, `mkdirSync`는 `recursive` 없이 1회 / `created: false`, `mkdirSync` 호출 없음 | 같은 파일 |
| Z10 | 상위 폴더 없음 | `create_parent_missing`, 아무 폴더도 생기지 않음 | 같은 파일 |
| Z11 | 상위 폴더가 정션 / 대상이 정션 | 둘 다 `reparse_point`(첫 검사가 드라이브 루트부터 상위를 lstat하므로 상위 정션도 생성 단계 전에 거부), `mkdirSync` 호출 없음 | 같은 파일 |
| Z12 | `mkdirSync`가 `EACCES` / `EEXIST`(경합) | `create_EACCES`, 예외 없음 / 재검사 후 `ok` | 같은 파일(모의 fs) |
| Z13 | 생성 직후 재검사 실패(대상이 재분석 지점으로 바뀜) | `create_verify_reparse_point`, 쓰기 없음 | 같은 파일(모의 fs) |
| Z14 | 대상 경로가 파일 | `not_dir`, 변경 없음 | 같은 파일 |
| Z15 | UNC·상대 경로 | I/O 없이 `unc_path`/`not_absolute` | 같은 파일(`spyFs`) |
| Z16 | 기본 경로 일치 / 정적 검사 | `core` 기본 경로 구간이 `init-deck-dir.ps1` 기본값과 일치. `core/`·`bridge/src/`에 `recursive: true` 폴더 생성 없음. 워커는 `ensureTrustedDir` 사용 | 같은 파일 |
| Z17 | LIVE(읽기 전용): 실제 `LOCALAPPDATA`·`USERPROFILE`, `AI_STATUS_DECK_LOCAL_ROOTS` 제거한 env | 기본 경로 검사 코드와 제공자별 상태만 진단 출력(경로 값 없음). 파일·폴더 생성/수정 없음 | 같은 파일 |
| B05 (변경) | 브리지: 설정·`LOCALAPPDATA` 모두 없음 | `dry_run_no_folder`, 폴더 생성 없음, 타이머 유지. 기존 "설정된 경로의 폴더가 없으면 건너뜀"은 B10으로 대체 | `orca plugin test bridge` |
| B10 | 승인 경로(볼륨 GUID)의 마지막 폴더만 없음 | 브리지가 폴더 1개 생성 후 `state.json`만 기록 | 같음 |
| B11 | 무설정: 임시 `LOCALAPPDATA`, 설정 없음 | `<LOCALAPPDATA>\AIStatusDeck` 생성, `state.json`만 기록 | 같음 |
| B12 | 무설정: 상위(`LOCALAPPDATA`) 없음 | `create_parent_missing`, 생성 없음, 워커 유지 | 같음 |
| B13 | 손상된 `AI_STATUS_DECK_LOCAL_ROOTS` + 임시 `LOCALAPPDATA` | `dry_run_no_folder`, `<LOCALAPPDATA>\AIStatusDeck` 생성 안 함(fail-closed) | 같음 |
| B14 | 무설정: `LOCALAPPDATA`가 정션 | `reparse_point`, 생성 없음 | 같음 |
| X10 (변경) | `PHASE1_SETUP.md` | 번호 단계는 정확히 2개(1. Orca 브리지, 2. Stream Deck 플러그인). `deck-env.ps1` dry run·`-Apply`·`-Rollback`은 고급 옵션에 유지. 개인 절대 경로 없음 | `test/phase1.test.mjs` |
| X14 (변경) | 이전 검증판 되돌리기 | 단언은 그대로, 위치만 `## 3.` → `## 고급 C.`, 이름 지속 범위는 2단계에 | `test/phase1-review.test.mjs` |
| X15 | 무설정 문서 | 2단계에 PowerShell 스크립트·환경변수·재부팅 불필요 명시, 기본 경로 표, 고급 옵션에 `init-deck-dir.ps1`·`deck-env.ps1`·`AI_STATUS_DECK_LOCAL_ROOTS`와 fail-closed 안내. README에 무설정 설치 안내 | `test/zero-config.test.mjs` |

## ZR: 무설정 보안·구조 검토 보완 (BLOCKED: Blocker 2 · Major 3 · Minor 2)

- 결정(사용자 승인): 출하 코드는 외부 프로세스(`child_process`) 0건·외부 통신 0건을 유지한다(TC-X01/X02 그대로). Node 내장 API로는 Windows 드라이브 유형(GetDriveType)과 DACL·소유자를 읽을 수 없으므로, 무설정 모드는 Windows `%LOCALAPPDATA%` 사용자 프로필 기본 ACL(현재 사용자·SYSTEM·Administrators)을 신뢰한다. 추가 ACL 강화를 원하는 환경만 선택적으로 `tools\init-deck-dir.ps1`을 쓴다.
- 고정 드라이브 규칙(B1, 프로세스 없음). `SystemDrive`·`SystemRoot`·`windir` 중 있는 값들이 같은 드라이브 문자를 가리켜야 한다. 다른 드라이브 문자는 `drive_not_fixed`다. 대상 드라이브를 열기 전에 `SystemRoot` 또는 `windir`의 디렉터리 정보에서 볼륨 일련번호를 구한다. 근거가 없거나 일련번호를 확인할 수 없으면 `system_drive_unknown`이다. 확인한 일련번호를 대상 드라이브 루트와 비교한다. 고급 A의 볼륨 GUID 경로는 설치에서 `Fixed`를 확인한다.
- Orca 호스트 허용 목록(Orca 1.4.x `ktc`): `PATH HOME USERPROFILE USER LOGNAME USERNAME LANG LC_ALL LC_CTYPE TZ TMPDIR TEMP TMP XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS SSH_AUTH_SOCK SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC PATHEXT PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS APPDATA LOCALAPPDATA ORCA_USER_DATA_PATH NODE_EXTRA_CA_CERTS NODE_USE_SYSTEM_CA SSL_CERT_FILE SSL_CERT_DIR` (+ `GIT_TERMINAL_PROMPT`, `ELECTRON_RUN_AS_NODE`, `SYSTEMROOT`는 `SystemRoot`로 전달). 세 시스템 변수는 모두 전달된다.
- 덱 경로 규칙(M1). `LOCALAPPDATA`가 있는 환경에서 명시 `deck`은 `%LOCALAPPDATA%\AIStatusDeck`과 실제 경로·볼륨·파일 ID가 일치할 때 사용한다. 마지막 폴더만 없으면 브리지는 양쪽에서 폴더가 없고 상위 폴더가 같은지 확인한 뒤 하나만 생성한다. 불일치 시 `deck_not_default`이며 Claude statusLine도 기록을 건너뛴다. `LOCALAPPDATA`가 없는 격리 테스트에서는 명시 값을 사용한다. `deck-env.ps1`은 User 저장소에서 기본과 다른 `-Path`를 exit 40 `custom_deck_unsupported`로 거부한다.

| TC | 지적 | 시나리오 | 기대 결과 | 확인 방법 |
|---|---|---|---|---|
| Z18 | B1 | 시스템 드라이브가 아닌 드라이브 문자(`Q:`, `Z:`)·UNC 경로를 `checkTrustedPath`·`checkTrustedPathAsync`·`openVerified`·`readJsonSafe`·`writeJsonAtomic`·`ensureTrustedDir`·`watchJson`에 전달 | `drive_not_fixed`/`unc_path`, `spyFs` 호출 0건, `fs.watch` 등록 없음 | `test/zero-config.test.mjs` |
| Z19 | B1 | `systemDrive(env)`: 세 변수 일부만 있음 / 모두 일치 / 하나라도 다른 문자 / 형식 오류 / 모두 없음, 이름 대소문자 혼합 | 있는 값끼리 일치하면 그 문자, 모순·형식 오류·없음은 `null`. 모순 env 주입 시 `checkTrustedPath`는 I/O 없이 `system_drive_unknown` | 같은 파일 |
| Z20 | B1 | Orca 호스트 축소 env(허용 목록만, 실제 값)에서 `LOCALAPPDATA`만 시스템 드라이브 임시 폴더로 바꿈 → 브리지 `deckDir`·`ensureTrustedDir`·`writeJsonAtomic` → `readDeckState` / 실제 축소 env로 실제 `LOCALAPPDATA` 검사(읽기 전용) | 시스템 드라이브 판정 성공, 폴더 1개 생성·`state.json` 기록·연결됨. 실제 `LOCALAPPDATA` 검사 `ok`, 아무것도 만들지 않음 | 같은 파일 |
| Z21 | B1 | 모의 fs에서 드라이브 루트의 볼륨 일련번호가 `SystemRoot`와 다름 / 실제 시스템 드라이브 임시 폴더 | `drive_not_fixed` / `ok` | 같은 파일 |
| Z22 | B2 | `ensureTrustedDir`로 무설정 기본 덱 경로가 아닌 드라이브 문자 폴더 생성 시도 | `create_not_default_root`, `mkdirSync` 0회. 기본 덱 경로(`env.LOCALAPPDATA` 기준)와 볼륨 GUID 루트는 생성 허용 | 같은 파일 |
| Z23 | B2 | `mkdir` 직후 새 폴더의 볼륨이 상위와 다름(모의) | `create_verify_volume`, 쓰기 없음 | 같은 파일 |
| Z24 | B2 | `writeJsonAtomic`: 검사 후 `rename` 직전 폴더 ID가 바뀜 / 임시 파일 핸들의 볼륨이 폴더와 다름(모의) | `changed` / `outside_root`, 임시 파일 삭제, 기존 파일 그대로 | 같은 파일 |
| Z25 | M1 | 명시 설정 `deck`이 기본 경로와 다름 / 같음(볼륨 GUID 표기) / `LOCALAPPDATA` 없음, 브리지 `deckDir`·`deckLocation`·`claudeLocation` 일치 | 다름은 `null`+`deck_not_default`, 같음·격리 환경은 명시 값. 세 함수가 모든 env에서 같은 폴더 | 같은 파일 |
| Z26 | M2 | `defaultMirrorRoots(env)`: 설정 없음·공백 / 시스템 드라이브 아닌 기준 변수·UNC·상대·`..`·드라이브 루트·변수 없음 / 설정 있음 | 기본 `claude`·`deck` 경로 / `null` / `null`(명시 설정은 기존 볼륨 GUID 경로 규칙) | 같은 파일 |
| Z27 | M2 | 패치한 statusLine, 설정 없음, 임시 `USERPROFILE`·`LOCALAPPDATA`(시스템 드라이브) / 덱 폴더 없음 / 손상된 설정 / 미러가 시스템 드라이브가 아닌 폴더를 받음 | `claude-usage.json` 기록 / 폴더 생성·기록 없음 / 기록 없음(fail-closed) / I/O 없이 `unsafe_path` | 같은 파일 |
| T32 | M1 | 실제 User 저장소 dry run에 기본과 다른 `-Path` | exit 40 `custom_deck_unsupported`, User 값 무변경 | `test/deck-env.test.mjs` |
| X16 | B2 | 보안 경계 문구 | `PHASE1_SETUP.md`·`PLAN.md`·이 문서에 외부 프로세스 0건·외부 통신 0건, 기본 ACL 신뢰, `init-deck-dir.ps1` 선택 강화 명시. TC-X01/X02 그대로 통과 | `test/zero-config.test.mjs` |
| X17 | M2 | Claude 미러 지원 범위 | `PHASE1_SETUP.md`·`README.md`에 Claude Code `statusLine` 1줄 등록과 미러 설치가 필요하고, 고급 A 없이 기본 경로에 기록됨을 명시. "고급 A를 먼저 적용" 문구 없음 | 같은 파일 |
| X18 | M3 | 일반 사용자 설치 | `PHASE1_SETUP.md`에 `.streamDeckPlugin` 더블클릭 설치, 배포자의 `streamdeck pack` 절차, `streamdeck link`는 개발자·로컬 소스 연결용으로 구분 | 같은 파일 |
| X19 | Minor 1·2 | 문서 현행화 | `PLAN.md`에 "설치 단계(B-0)에서만 만듭니다" 없음, 브리지 안전 자동 생성 + 선택적 ACL 강화. `PHASE1_SETUP.md` 1단계에 Orca API 권한(`workspace:read`, `agent:read`)과 `trusted-worker`의 OS 권한(로컬 `state.json` 기록 범위) 차이 | 같은 파일 |
| Z09·Z10·Z12·Z13 (변경) | B2 | 생성 대상이 무설정 기본 덱 경로가 되도록 `{ env: { LOCALAPPDATA } }` 주입 | 단언은 그대로 | 같은 파일 |
| B15 | B1 | 브리지 워커를 Orca 호스트 축소 env(허용 목록 변수만)로 실행, 임시 `LOCALAPPDATA` | `<LOCALAPPDATA>\AIStatusDeck` 생성, `state.json`만 기록 | `orca plugin test bridge` |
| B16 | M1 | 명시 `deck`이 `<LOCALAPPDATA>\AIStatusDeck`과 다름 | `state.json 미기록 (deck_not_default)`, 어디에도 생성 없음 | 같음 |
| F03 (변경) | B1 | 매핑 드라이브 | 시스템 드라이브가 아닌 문자는 I/O 없이 `drive_not_fixed`. 시스템 문자가 공유로 재매핑된 경우는 기존처럼 실제 경로(UNC)로 `remote_volume` | `test/paths.test.mjs` |
| F09 (변경) | B1 | 첫 접근 순서 | `SystemRoot` 볼륨 확인 → 드라이브 루트 확인 → 각 상위 폴더 lstat → realpath | 같은 파일 |
| — | 테스트 기반 | 임시 폴더 위치 | `test/helpers.mjs`의 `tempDir`는 `%TEMP%`(시스템 드라이브) 아래 `aisd-*`. 저장소 위치에 의존하는 PowerShell 도구 테스트(`tools.test.mjs`)만 `<repo>\.tmp`(`repoTempDir`) 유지. 모든 테스트가 `finally`에서 삭제 | 전체 실행 후 잔여 폴더 0개 확인 |

### 잔여 검토 사항 회귀 검증

| TC | 지적 | 시나리오 | 기대 결과 | 확인 방법 |
|---|---|---|---|---|
| Z28 | B1 | `SystemDrive`만 있거나 `SystemRoot` 또는 `windir`의 볼륨을 확인할 수 없음. 동기·비동기 경로 검사 및 브리지 사본에 주입 | `system_drive_unknown`, 대상 드라이브 `lstat` 0회. 정상 `windir`의 `lstat`은 첫 대상 `lstat`보다 앞섬 | `test/zero-config.test.mjs`, TC-F09, TC-B15 |
| Z29 | B2 | 첫 `rename`이 `EPERM`을 반환한 직후 대상 폴더의 파일 ID 또는 볼륨 ID가 바뀜 | `changed`, `rename` 총 1회, 임시 파일 삭제, 기존 파일 보존 | `test/zero-config.test.mjs` |
| Z25·Z30 | M1 | 다른 GUID와 동일한 볼륨 하위 경로, 실제 기본 폴더의 GUID 경로, Claude statusLine에 명시한 커스텀 덱 | 코어·브리지·Stream Deck은 실제 기본 폴더의 경로와 볼륨·파일 ID가 일치할 때만 허용. Claude는 커스텀 덱에 기록하지 않고 실제 기본 폴더에는 기록 | `test/zero-config.test.mjs` |
| X20 | M3 | `bridge/orca-plugin.json`만 있는 배포 폴더와 매니페스트 없이 설치 문서만 있는 폴더에서 첫 PowerShell 블록 실행 | 배포 폴더는 통과, 매니페스트가 없는 폴더는 중단 | `test/phase1-review.test.mjs` |
| R12 | Minor | Claude 5h 63% PNG 및 SVG 배경 비교 | 녹색 `#1B7A43` 일치, PNG 메타데이터에 개인 정보 없음 | PNG 픽셀·청크 검사 |

### 사용량 키 잔여량 색 구간 변경 (51 / 20)

- 요청: 잔여량 배경색 구간을 **51% 이상 녹색, 20~50% 노랑, 19% 이하 빨강**으로 바꾼다(기존 70 / 30). 색은 계속 **표시된(반올림) 잔여 %** 기준이다. 사용률을 정수로 반올림(`Math.round`)한 뒤 잔여 = 100 − 사용이므로, 원시 잔여 19.5는 사용 80.5 → 81 → 표시 19%, 50.5는 사용 49.5 → 50 → 표시 50%.

| TC | 시나리오 | 기대 결과 | 확인 방법 |
|---|---|---|---|
| R06 (변경) | 사용 0·49 / 50·80 / 81·100% (잔여 100·51 / 50·20 / 19·0%) | 녹색 `#1B7A43`+흰 글씨 / 노랑 `#EAB308`+`#111827` 글씨 / 빨강 `#C92A2A`+흰 글씨. `usageBand(51)`=high, `50`·`20`=mid, `19`=low | `test/phase1.test.mjs` |
| R07 (변경) | "사용 %" 모드, 사용 81% / 80% | 잔여 19% 빨강 / 잔여 20% 노랑(색은 잔여량 기준 유지) | 같은 파일 |
| R11 (변경) | 원시 잔여 19.5 / 19.51 / 50.5 / 50.51 | 표시 19%(빨강) / 20%(노랑) / 50%(노랑) / 51%(녹색) | `test/phase1-review.test.mjs` |
