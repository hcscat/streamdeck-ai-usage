# Phase 1 실행 가이드 (Codex 리뷰 통과 후 주인님 실행)

재부팅 뒤에도 Stream Deck·Orca·Claude Code가 운영 루트를 스스로 찾도록 환경변수를 영구 등록하고, Orca 브리지와 Stream Deck 플러그인을 연결합니다. Phase 0 Part B(B-0 폴더 초기화, B-1 Claude 미러, B-2 개발 도구, B-3 플러그인 링크)가 끝난 상태를 전제로 합니다.

- 실행 위치: **주인님의 일반 PowerShell**(도구 샌드박스 셸 아님). 저장소 루트에서 시작합니다.
- 코드 블록은 위에서부터 같은 PowerShell 창에 그대로 붙여 넣습니다. 외부 명령마다 `$LASTEXITCODE`를 확인해 실패하면 `throw`로 즉시 멈춥니다. 멈추면 출력만 확인하고 다음 블록으로 넘어가지 않습니다.
- 경로 값(볼륨 GUID 경로)은 출력하지 않습니다. 결과나 기록 파일을 외부에 공유하지 않습니다.

```powershell
$ErrorActionPreference = 'Stop'
$repo = (Get-Location).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo 'docs\PHASE1_SETUP.md') -PathType Leaf)) { throw '저장소 루트에서 실행해 주세요.' }
$rec = Join-Path $env:USERPROFILE 'Documents\ai-status-deck-install'
New-Item -ItemType Directory -Force $rec | Out-Null
function Get-DeckResult($Lines) { (@($Lines)[-1] -replace '^RESULT ', '') | ConvertFrom-Json }
```

- 기록 폴더 `$rec`는 B-0에서 만든 폴더입니다. `deck-env.ps1`은 적용과 되돌리기 모두 같은 기준을 씁니다. 이 폴더가 로컬 고정 드라이브에 있고, 정션이 없고, 주인님 소유이며, 다른 사용자의 쓰기 권한이 없어야 합니다. 상위 폴더(`Documents`)도 주인님 소유여야 하고, 다른 사용자에게 하위 폴더 삭제·권한 변경·소유권 가져오기 권한이 없어야 합니다. 아니면 exit 42 `unsafe_record_dir`입니다. 새로 만든 폴더가 거부되면 `init-deck-dir.ps1 -Path $rec -RecordDir $env:TEMP -Apply`로 권한을 강화한 뒤 다시 실행합니다.

## 1. 사용자 환경변수 영구 등록 (dry run → `-Apply`)

`tools\deck-env.ps1`은 항상 `init-deck-dir.ps1 -PrepareRoots`를 거칩니다. 이 단계에서 4역할(덱·Claude·Codex·Gemini)의 로컬 고정 볼륨·정션·소유자·ACL을 검증하고, 결과를 `AI_STATUS_DECK_LOCAL_ROOTS`로 **사용자(User) 범위**에 저장합니다. 손으로 쓴 `-Configuration`은 사용자 환경에서 거부됩니다(exit 40). 기본 위치와 다른 원본은 `-ClaudeDir`, `-CodexDir`, `-GeminiDir`로 지정합니다.

```powershell
$dry = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1"; if ($LASTEXITCODE -ne 0) { throw "dry run 실패: $($dry[-1])" }
$dry[-1]
```

- dry run Pass: `"mode":"dry_run"`, `"roles":["deck","claude","codex","gemini"]`(없는 원본은 빠짐), 처음이면 `"would_change":true`

```powershell
$applied = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1" -Apply -RecordDir $rec; if ($LASTEXITCODE -ne 0) { throw "적용 실패: $($applied[-1])" }
$envRecord = (Get-DeckResult $applied).record
"기록 파일: $envRecord"
```

- 적용 Pass: exit 0, `"changed":true`, `"verified":true`. 같은 값을 다시 적용하면 `"changed":false`로 아무것도 바꾸지 않습니다.
- 하는 일:
  - 로그인 세션이나 `-Path`가 달라도 같은 사용자는 Windows의 기본 로컬 앱 데이터 아래 `AIStatusDeck` 폴더에서 하나의 배타 잠금을 씁니다. 이 기본 폴더는 환경변수 적용 전에 초기화돼 있어야 합니다. 실행이 끝나면 잠금 파일은 지워집니다. 다른 실행이 잠금을 잡고 있으면 exit 46 `busy`, 기본 폴더가 기록 폴더 기준에 맞지 않으면 exit 46 `lock_unavailable`입니다.
  - 이전 값이 커서 기록이 16 KiB(되돌리기 상한)를 넘으면 값도 기록도 바꾸지 않고 exit 42 `record_too_large`로 멈춥니다.
  - 이전 값(없었으면 "없었음"), 새 값의 SHA-256, 저장소 식별(사용자 SID)을 담은 **새** 기록 파일을 먼저 씁니다.
  - 쓰기 직전에 현재 값을 다시 비교합니다. 그사이 바뀌었으면 exit 43으로 멈추고 쓰지 않습니다.
  - 값을 저장한 뒤 다시 읽어 확인합니다.
- 실패 코드: 40 설정 값 거부, 41 루트 검증 실패, 42 기록 폴더·기록 문제, 43 그사이 값 변경, 44 읽기·기록·저장·확인 읽기 실패, 46 다른 실행 중 또는 잠금 폴더 문제, 47 예상하지 못한 오류. 어떤 실패든 마지막 줄은 `RESULT`입니다.
  - 기록을 쓴 뒤의 44에는 `RESULT`에 `record`가 있습니다. 아래 되돌리기에 그 경로를 그대로 씁니다. 기록을 쓰기 전의 44(`read_failed`, `record_failed`)는 아무것도 바꾸지 않았습니다.
- **새 환경 상속:** User 환경변수는 바꾼 뒤 **새로 시작한** 프로그램만 받습니다. 이미 열린 PowerShell, 터미널, Orca, Stream Deck은 이전 환경을 그대로 가집니다. 적용하거나 되돌린 뒤에는 Stream Deck 앱과 Orca를 완전히 종료하고 시작 메뉴에서 다시 실행합니다. Claude Code는 **새 PowerShell** 창에서 시작합니다. 가장 확실한 방법은 로그아웃 후 다시 로그인하거나 재부팅하는 것입니다.
- 되돌리기: 이번 적용이 쓴 값이 그대로일 때만 이전 값을 복원합니다. 원래 값이 없었으면 변수를 지웁니다.

```powershell
if (-not $envRecord) { $envRecord = Read-Host '1단계 적용 RESULT의 record 경로를 붙여 넣으세요' }
$undo = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1" -Rollback -RecordFile $envRecord; if ($LASTEXITCODE -ne 0) { throw "되돌리기 중단: $($undo[-1])" }
$undo[-1]
```

- 적용 뒤 누군가 값을 바꿨으면 exit 43으로 멈추고 아무것도 바꾸지 않습니다. 다시 실행하면 `"already":true`입니다.
- 되돌리기는 적용과 **같은 기록 폴더 기준**을 씁니다. 기록 파일을 `$rec`에 둔 채 실행합니다. 권한과 크기는 읽기에 쓰는 핸들에서 확인하고, 비교용 핸들로 경로의 파일 ID를 대조합니다.
- 기록 폴더나 그 상위 폴더를 다른 사용자가 바꿀 수 있거나, 기록 파일에 다른 사용자의 쓰기 권한이 있거나, 16 KiB를 넘거나, 형식이 다르거나, 다른 저장소의 기록이면 exit 42로 거부합니다. 되돌린 뒤에도 위의 "새 환경 상속"처럼 앱을 다시 시작합니다.

## 2. Orca 브리지 플러그인 설치·활성화

브리지(`bridge/`, id `ai-status-bridge`)는 권한 `workspace:read`와 `agent:read`만 요청합니다. 쓰기·터미널·실행·네트워크 권한은 없습니다(TC-X03). 먼저 저장소 검증을 다시 돌립니다.

```powershell
orca plugin validate "$repo\bridge" --json; if ($LASTEXITCODE -ne 0) { throw '브리지 validate 실패' }
orca plugin test "$repo\bridge"; if ($LASTEXITCODE -ne 0) { throw '브리지 test 실패' }
```

승인 사전 조회입니다. 정상이면 exit 3(`approval_required`)이고, 요청 권한과 승인 지문을 보여 주며 아무것도 설치하지 않습니다.

```powershell
orca plugin install "$repo\bridge" --json; if ($LASTEXITCODE -ne 3) { throw '승인 사전 조회가 예상(exit 3)과 다릅니다. 출력을 확인하세요.' }
```

출력된 권한이 `workspace:read`, `agent:read` 두 개뿐인지 확인합니다. 그다음 출력의 승인 지문을 붙여 넣어 실제로 설치합니다. 지문은 이 플러그인의 버전·파일·권한에 묶여 있습니다.

```powershell
$fingerprint = Read-Host '위 출력의 승인 지문(--approve 다음 값)을 붙여 넣으세요'
if (-not $fingerprint) { throw '승인 지문이 비어 있습니다.' }
orca plugin install "$repo\bridge" --approve $fingerprint --json; if ($LASTEXITCODE -ne 0) { throw '브리지 설치 실패' }
orca plugin list --json; if ($LASTEXITCODE -ne 0) { throw '플러그인 목록 조회 실패' }
```

- Pass: 목록에 `local.ai-status-bridge`가 보이고 상태가 오류가 아닙니다. `%LOCALAPPDATA%\AIStatusDeck\state.json`이 생기고 15초마다 갱신됩니다(파일 수정 시각으로 확인). `orca plugin logs local.ai-status-bridge`에 오류가 없습니다.
- 되돌리기: 플러그인 키는 `orca plugin list`에 보이는 값을 씁니다. `state.json`은 덱 자신의 파일이라 남아 있어도 무해합니다.

```powershell
orca plugin uninstall local.ai-status-bridge --json; if ($LASTEXITCODE -ne 0) { throw '브리지 제거 실패' }
```

## 3. Stream Deck 플러그인 리빌드·재시작

리빌드 전에 되돌릴 대상을 먼저 준비합니다. 작업 트리의 플러그인 폴더에는 이미 Phase 1이 들어 있어서, 지금 복사하면 Phase 1을 백업하게 됩니다. 그래서 **이전 검증판(커밋 `26a82da`, Phase 0)**을 작업 트리 밖의 별도 복구 폴더에 풀어 빌드하고 검증해 둡니다. 작업 트리는 덮어쓰지 않습니다.

```powershell
$prevRoot = Join-Path $rec ('phase0-restore-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
git -C $repo archive --format=zip -o "$prevRoot.zip" 26a82da; if ($LASTEXITCODE -ne 0) { throw 'git archive 실패' }
Expand-Archive -LiteralPath "$prevRoot.zip" -DestinationPath $prevRoot
$prevPlugin = Join-Path $prevRoot 'streamdeck\local.ai-status-deck.sdPlugin'
Copy-Item -LiteralPath "$repo\streamdeck\local.ai-status-deck.sdPlugin\ui\sdpi-components.js" -Destination (Join-Path $prevPlugin 'ui')
Copy-Item -LiteralPath "$repo\streamdeck\vendor.lock.json" -Destination (Join-Path $prevRoot 'streamdeck\vendor.lock.json') -Force
Copy-Item -LiteralPath "$repo\streamdeck\rollup.config.mjs" -Destination (Join-Path $prevRoot 'streamdeck\rollup.config.mjs') -Force
"이전 검증판 복구 폴더: $prevPlugin"
```

- `26a82da`에는 PI 라이브러리(`sdpi-components.js`, 같은 v4.0.1 고정 파일)와 그 SHA-256 기록이 아직 없습니다. 같은 파일과 해시 기록을 복구 폴더로 복사합니다. Rollup 설정은 TypeScript 출력 위치를 명시한 호환 버전을 복사합니다. 번들 대상 소스와 매니페스트는 Phase 0의 파일입니다. 빌드가 공급 파일 해시를 다시 검증합니다.

```powershell
Push-Location (Join-Path $prevRoot 'streamdeck')
npm install --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { Pop-Location; throw '이전 검증판 npm install 실패' }
npm run build; if ($LASTEXITCODE -ne 0) { Pop-Location; throw '이전 검증판 build 실패' }
Pop-Location
streamdeck validate $prevPlugin; if ($LASTEXITCODE -ne 0) { throw '이전 검증판 streamdeck validate 실패' }
if (-not (Test-Path -LiteralPath (Join-Path $prevPlugin 'bin\plugin.js') -PathType Leaf)) { throw '이전 검증판 bin\plugin.js 없음' }
if (-not (Select-String -LiteralPath (Join-Path $prevPlugin 'manifest.json') -Pattern 'render-test' -Quiet)) { throw 'Phase 0 manifest가 아닙니다(render-test 액션 없음)' }
"이전 검증판 준비 완료: $prevPlugin"
```

- Pass: build exit 0, `✔ Validation successful`, `bin\plugin.js` 있음, manifest에 Phase 0의 `render-test` 액션 있음. 이 확인이 모두 끝나야 아래 리빌드로 넘어갑니다.
- `26a82da`에는 `package-lock.json`이 없어서 `npm install`을 씁니다. 직접 의존성은 `package.json`에 정확한 버전으로 고정돼 있습니다. Phase 0 코드의 타입 경고가 출력될 수 있지만 build exit 0이면 됩니다.

```powershell
Push-Location "$repo\streamdeck"
npm ci; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm ci 실패' }
npm run typecheck; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'typecheck 실패' }
npm run build; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'build 실패' }
streamdeck validate local.ai-status-deck.sdPlugin; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck validate 실패' }
streamdeck restart local.ai-status-deck; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck restart 실패' }
Pop-Location
```

- `npm ci`는 `package-lock.json`을 그대로 설치합니다(`ignore-scripts=true`). typecheck는 에러 0이어야 합니다. build는 PI 파일 해시를 먼저 검증한 뒤 `bin/plugin.js`를 만듭니다.
- Phase 1 변경:
  - AI 사용량 키 배경색: 잔여 70% 이상 녹색, 30~69% 노랑+검정 글씨, 29% 이하 빨강, 리셋·값 없음은 진회색
  - 오래됨(Stale): 흐리게 하지 않고 점선 테두리와 `N분 전`으로만 표시
  - 프로젝트 키 드롭다운
  - `[테스트] 렌더 비교` 액션 제거
- 이미 키에 `[테스트] 렌더 비교` 액션을 놓아 두었다면, 재시작 뒤 그 키는 더 이상 동작하지 않으니 Stream Deck 앱에서 지웁니다.
- 되돌리기: 위에서 검증한 이전 검증판 복구 폴더를 다시 확인한 뒤 링크를 바꿉니다. 작업 트리는 건드리지 않습니다. 새 빌드로 돌아갈 때는 같은 방식으로 `$repo\streamdeck\local.ai-status-deck.sdPlugin`을 다시 링크합니다.

```powershell
if (-not $prevPlugin) { $prevPlugin = Read-Host '3단계에서 출력된 이전 검증판 복구 폴더 경로를 붙여 넣으세요' }
$phase1Plugin = Join-Path $repo 'streamdeck\local.ai-status-deck.sdPlugin'
streamdeck validate $prevPlugin; if ($LASTEXITCODE -ne 0) { throw '이전 검증판 확인 실패: 링크를 바꾸지 않습니다' }
if (-not (Select-String -LiteralPath (Join-Path $prevPlugin 'manifest.json') -Pattern 'render-test' -Quiet)) { throw 'Phase 0 manifest가 아닙니다: 링크를 바꾸지 않습니다' }
streamdeck unlink local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'streamdeck unlink 실패' }
streamdeck link $prevPlugin; if ($LASTEXITCODE -ne 0) {
    streamdeck link $phase1Plugin; if ($LASTEXITCODE -ne 0) { throw 'Phase 0 링크와 Phase 1 링크 복구가 모두 실패했습니다.' }
    streamdeck restart local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'Phase 1 링크는 복구했으나 재시작에 실패했습니다.' }
    throw 'Phase 0 링크 실패로 Phase 1 링크를 복구하고 재시작했습니다.'
}
streamdeck restart local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'streamdeck restart 실패' }
```

- Phase 0 링크 설치에 실패하면 원래 Phase 1 폴더를 재연결하고 재시작한 뒤 중단합니다. 오류 출력에서 링크와 재시작의 복구 결과를 확인합니다.

## 4. Stream Deck Neo `ORCA` 폴더에서 프로젝트 4키 드롭다운 확인

1. Stream Deck 앱에서 Neo의 `ORCA` 폴더를 엽니다. 프로젝트 키 4개에 "AI Status Deck → 프로젝트 상태" 액션을 놓습니다(이미 있으면 그대로 둡니다).
2. 키를 하나 선택하면 오른쪽 속성 창에 **프로젝트 드롭다운**이 나옵니다. 목록은 `state.json`의 로컬 프로젝트 이름이고, 저장되는 값은 불투명 키(`local::ws_…`)입니다. 설정은 속성 창만 저장하고, 플러그인은 읽기만 합니다.
   - `Orca 브리지 연결 대기 중...`만 보이면 2단계(브리지)와, 1단계 뒤 앱을 다시 시작했는지 확인합니다.
   - 목록이 바뀌면 열어 둔 속성 창에도 자동 반영됩니다. 새로 고침 버튼으로 다시 불러올 수도 있습니다.
   - 프로젝트가 Orca에서 사라지면 저장한 키는 `목록에 없음` 아래에 마지막 이름으로 남고, 키에는 그 이름과 `미확인`이 표시됩니다.
   - 프로젝트 이름이 Orca에서 바뀌면 최신 이름은 플러그인 메모리에서만 유지됩니다. 플러그인을 다시 시작한 뒤 그 프로젝트가 목록에 없으면, 속성 창에서 마지막으로 선택할 때 저장한 이름이 표시될 수 있습니다.
3. 필요하면 **별칭**(최대 6자, 권장 4~6자)을 입력합니다. 비우면 프로젝트 이름이 키에 나옵니다.
4. 키 4개를 빠르게 번갈아 선택해도 속성 창마다 자기 키의 목록과 선택값이 보이는지 확인합니다.
5. Pass:
   - 4키 모두 선택한 프로젝트 이름(또는 별칭)과 상태(`작업중`·`확인필요`·`완료`·`대기`)를 보여 줍니다.
   - AI 사용량 3키는 잔여량 구간 색으로 보입니다.
   - 짧게 누르면 `5h ↔ 7d`, 길게 누르면 `남음 ↔ 사용`이 바뀌어도 배경색 기준(잔여량)은 그대로입니다.
6. 되돌리기: 키의 액션을 Stream Deck 앱에서 지우거나, 드롭다운에서 다른 프로젝트를 고릅니다. 설정은 키마다 Stream Deck 앱에 저장됩니다.
