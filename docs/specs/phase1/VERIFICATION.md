# AI 상태덱 Phase 1 검증 명세 (읽기 전용 7키 MVP)

- 근거: Phase 0 Part B 실기기 피드백 3건(Stale 어두움, 잔여량 배경색, 프로젝트 수동 키 입력)과 B-2 실측 사소 이슈
- 순서(TDD): 아래 TC를 테스트로 먼저 추가 → `node --test test/` 실패 확인(`.tmp/phase1-red-run.txt`) → 구현 → 전체 통과
- 외부 환경(사용자 환경변수, Orca 설치 플러그인, Claude `statusline-command.js`, git 커밋)은 바꾸지 않습니다. 환경변수 스크립트는 `.tmp/` 아래 모의 저장소 파일로만 실행합니다.

## R: AI 사용량 키 배경색과 Stale 시인성 (`core/render.mjs`)

| TC | 시나리오 | 기대 결과 |
|---|---|---|
| R06 | 잔여 100·70 / 69·30 / 29·0% | 배경 녹색 `#1B7A43`+흰 글씨 / 노랑 `#EAB308`+`#111827` 글씨 / 빨강 `#C92A2A`+흰 글씨. 노랑 배경에 흰 글씨 없음 |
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
| R11 | Minor 2 | 원시 잔여 29.5 / 69.5 vs 29.51 / 69.51 | 표시 29%(빨강) / 69%(노랑) vs 30%(노랑) / 70%(녹색). 색은 표시값 기준 |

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
