# AI Usage Deck 설치 가이드 (무설정)

**무설정(Zero-config) 2단계**로 설치합니다. ① Stream Deck 플러그인 설치(`.streamDeckPlugin` 하나) → ② Claude 사용량 연결(Claude Code `statusLine` 1줄). PowerShell 스크립트(`tools\` 아래) 실행, 환경변수 등록, 앱 재시작을 위한 로그아웃·재부팅은 **필요 없습니다**. 플러그인은 Windows가 모든 앱에 주는 `LOCALAPPDATA`·`USERPROFILE`에서 아래 기본 경로를 스스로 찾습니다.

| 키 | 기본 경로 | 쓰는 쪽 / 읽는 쪽 |
|---|---|---|
| Claude | `%LOCALAPPDATA%\AIStatusDeck` (`claude-usage.json`) | 동봉 statusLine(또는 기존 statusLine 패치)이 씀 / 플러그인이 읽음. 폴더는 Claude 키가 처음 보일 때 플러그인이 1개만 만듦 |
| ChatGPT | `%USERPROFILE%\.codex` (`sessions\…\rollout-*.jsonl`) | Codex CLI가 씀 / 플러그인이 읽기만 함 |
| Gemini | `%USERPROFILE%\.gemini\antigravity-cli\quota-mirror` (`quota-snapshot.json`) | `local.agy-usage` 미러가 씀 / 플러그인이 읽기만 함 |

- **보안 경계:** 출하 코드는 외부 프로세스(`child_process`) 0건·외부 통신 0건을 유지합니다. 로컬 파일만 읽고, 쓰는 것은 동봉 statusLine의 `claude-usage.json` 하나뿐입니다. Node 내장 API로는 폴더 권한(DACL·소유자)을 읽을 수 없으므로, 무설정 모드는 Windows `%LOCALAPPDATA%` 사용자 프로필 기본 ACL(현재 사용자·SYSTEM·Administrators만 쓰기 가능)을 신뢰합니다. 추가 ACL 강화를 원하는 환경만 선택적으로 `init-deck-dir.ps1`(고급 A)을 사용합니다.
- 기본 경로도 매번 검사한 뒤에만 읽고 씁니다. ① 첫 파일 접근 전에 경로가 로컬 드라이브 문자 경로이고 그 문자가 **Windows 시스템 드라이브**(보통 `C:`, 고정 로컬 디스크)인지 확인합니다. 네트워크·매핑·`subst`·이동식 드라이브와 UNC·장치 경로는 파일에 손대기 전에 거부합니다. ② 드라이브 루트가 Windows 폴더와 같은 볼륨인지, 드라이브 루트부터 정션·심볼릭 링크가 없는지, 실제 경로가 표기와 같은지 확인합니다. 하나라도 어긋나면 그 키는 값 없이 `--`만 표시합니다. 프로필(`%LOCALAPPDATA%`)을 시스템 드라이브가 아닌 곳으로 옮긴 PC는 고급 A가 필요합니다.
- 플러그인은 Claude 키가 보일 때(또는 속성 창에서 키를 Claude로 바꿀 때)만 **`%LOCALAPPDATA%\AIStatusDeck` 하나를** 비재귀로 만듭니다. `LOCALAPPDATA`가 없거나, 설정이 깨졌거나, 경로에 정션이 있으면 아무것도 만들지 않고 거부합니다. 만든 직후 정션 여부와 상위와 같은 볼륨인지 다시 검사합니다.
- 값이 없으면 키에 `5H --`처럼 표시됩니다. ChatGPT·Gemini 키는 각 도구가 위 경로에 파일을 남겨야 값이 나옵니다.
- **비제휴 고지(not affiliated):** 이 플러그인은 Anthropic·OpenAI·Google과 제휴하지 않았습니다. 브랜드 아이콘은 어떤 구독의 사용량인지 구분하는 용도로만 씁니다.
- 아래 명령은 PowerShell 창에 위에서부터 붙여 넣습니다. 외부 명령마다 `$LASTEXITCODE`를 확인해 실패하면 `throw`로 멈춥니다.

```powershell
$ErrorActionPreference = 'Stop'
```

## 1. Stream Deck 플러그인 설치

### 1-A. 일반 사용자: `.streamDeckPlugin` 패키지 설치

배포자에게 받은 `local.ai-status-deck.streamDeckPlugin` 파일을 **더블클릭**합니다. Stream Deck 앱이 설치 확인 창을 띄우고, 확인하면 플러그인이 설치됩니다. 개발 환경(Node.js, `npm`, `streamdeck` CLI), 저장소, `streamdeck link`는 필요 없습니다. 이 파일 하나에 플러그인, 속성 창, 동봉 Claude statusLine(`bin\claude-statusline.mjs`)이 모두 들어 있습니다.

- 업데이트: 새 버전의 `.streamDeckPlugin` 파일을 다시 더블클릭하면 덮어써 설치됩니다.
- 제거: Stream Deck 앱의 플러그인 관리(환경설정 → 플러그인)에서 `AI Usage Deck`을 제거합니다. 2단계의 `statusLine` 줄도 함께 지웁니다.
- 파일은 신뢰할 수 있는 배포자에게서만 받습니다. 패키지는 아래 1-B의 절차로 만든 것이어야 합니다.

### 1-B. 배포자: 패키지 만들기 (`streamdeck pack`)

배포자는 저장소 루트에서 빌드·검증한 뒤 `streamdeck pack`으로 `.streamDeckPlugin` 파일을 만듭니다. `pack`은 검증을 다시 실행하고, 실패하면 파일을 만들지 않습니다. 마지막의 `inspect-pack.mjs`는 패키지 안에 `.gitattributes`·테스트·샘플·소스가 없고 필수 파일이 모두 있는지 확인합니다.

```powershell
$repo = (Get-Location).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo 'streamdeck\local.ai-status-deck.sdPlugin\manifest.json') -PathType Leaf)) { throw '저장소 루트에서 실행해 주세요.' }
$dist = Join-Path $env:TEMP 'ai-usage-deck-dist'
New-Item -ItemType Directory -Force $dist | Out-Null
Push-Location "$repo\streamdeck"
npm ci; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm ci 실패' }
npm run typecheck; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'typecheck 실패' }
npm run build; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'build 실패' }
streamdeck validate local.ai-status-deck.sdPlugin; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck validate 실패' }
streamdeck pack local.ai-status-deck.sdPlugin --output $dist --force; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck pack 실패' }
node "$repo\tools\inspect-pack.mjs" (Join-Path $dist 'local.ai-status-deck.streamDeckPlugin'); if ($LASTEXITCODE -ne 0) { Pop-Location; throw '패키지 검사 실패' }
Pop-Location
"패키지: $(Join-Path $dist 'local.ai-status-deck.streamDeckPlugin')"
```

- Pass: 모든 명령 exit 0, 검사 마지막 줄 `RESULT {"entries":…,"problems":0}`. 만든 파일 하나(`local.ai-status-deck.streamDeckPlugin`)만 전달합니다.

### 1-C. 개발자 / 로컬 소스 연결 (`streamdeck link`)

저장소 소스를 직접 빌드해 Stream Deck 앱에 연결하는 개발자용 경로입니다. 일반 사용자는 1-A를 씁니다. 1-B 블록의 `npm ci`·typecheck·build·validate까지 실행한 뒤, 처음에는 플러그인 폴더를 연결합니다(1-A로 설치한 PC에서는 하지 않습니다).

```powershell
Push-Location "$repo\streamdeck"
streamdeck link local.ai-status-deck.sdPlugin; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck link 실패' }
Pop-Location
```

이미 연결돼 있으면(다시 빌드한 경우) 플러그인만 다시 시작하고, 연결을 끊을 때는 `unlink`를 씁니다.

```powershell
streamdeck restart local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'streamdeck restart 실패' }
```

```powershell
streamdeck unlink local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'streamdeck unlink 실패' }
```

### 키 배치와 확인 (1-A·1-C 공통)

1. Stream Deck 앱에서 "AI Usage Deck → AI Usage" 액션을 원하는 키에 놓습니다(구독마다 1개씩, 같은 구독을 5H·7D로 2개 놓아도 됩니다).
2. 키를 선택하면 오른쪽 속성 창에서 고릅니다. 설정은 속성 창만 저장하고, 플러그인은 읽기만 합니다.
   - **AI:** `Claude` / `ChatGPT` / `Gemini`
   - **Window:** `5H` / `7D`, **Ring shows:** `Remaining %`(기본) / `Used %`
   - **Background:** `Dark Brand (E1)`(기본, 어두운 브랜드 배경 + 신호등 링) / `Vivid Brand (E2)`(선명한 브랜드 배경 + 흰·노랑·분홍 링), **Traffic bg (E3):** `On`이면 배경 자체가 녹·노·빨
   - **Colours:** 잔여 기준 녹 51 이상·빨 20 미만·깜빡임 20 이하, 사용 기준 녹 49 이하·빨 80 초과·깜빡임 80 이상(1~99). 입력 중에는 미리보기만 바뀌고, 칸을 벗어나거나 `Apply`를 누를 때 한 번에 저장됩니다.
   - **Blink:** 구간이 나빠지거나 깜빡임 기준에 들어가거나 리셋이 끝났을 때 0.4초 간격으로 6프레임 깜빡입니다. `Off`면 깜빡이지 않습니다.
3. 키를 누르면(짧게·길게 모두) 그 구독의 로컬 파일을 즉시 다시 읽고, 결과가 정상이면 체크, 값이 없거나 오류면 경고 표시를 잠깐 보여 줍니다. 깜빡이는 중에 누르면 깜빡임이 멈춥니다. 설정은 바뀌지 않습니다.
4. Pass: 링이 선택한 %를 보여 주고, 하단에 `5H 1h 49m`처럼 리셋까지 남은 시간이 나옵니다. 오래된 값은 링이 점선(`stroke-dasharray`)으로, 리셋 시각이 지난 값은 잔여 100%·`5H --`·점선 링으로 보입니다.
5. 되돌리기: 키의 액션을 Stream Deck 앱에서 지웁니다. 플러그인 제거는 1-A의 제거 항목을 따릅니다.

## 2. Claude 사용량 연결 (statusLine 1줄)

Claude Code는 설정에 등록된 statusLine 명령에만 사용량(`rate_limits`)을 넘겨줍니다. **아직 statusLine을 쓰지 않는다면** 플러그인에 동봉된 `bin\claude-statusline.mjs`를 `%USERPROFILE%\.claude\settings.json`에 `statusLine` **1줄**로 등록합니다. 이미 자기 statusLine이 있으면 그대로 두고 고급 B(기존 statusLine 패치)를 씁니다.

동봉 스크립트는 상태줄에 `Claude · 5H 63% · 7D 88% left` 한 줄을 출력하고, `rate_limits`의 5시간·7일 두 창(`used_percentage`, `resets_at`)만 `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`에 씁니다. 세션·모델·경로 등 다른 값은 쓰지 않고, 폴더를 만들지 않으며(1단계의 플러그인이 만듦), 150 ms 예산을 넘기거나 실패해도 상태줄 출력은 그대로입니다(fail-open, 항상 exit 0). 아래 블록은 설치된 스크립트를 확인하고 settings.json에 넣을 줄을 출력만 합니다. 파일은 바꾸지 않습니다.

```powershell
$statusScript = Join-Path $env:APPDATA 'Elgato\StreamDeck\Plugins\local.ai-status-deck.sdPlugin\bin\claude-statusline.mjs'
if (-not (Test-Path -LiteralPath $statusScript -PathType Leaf)) { throw '1단계 플러그인 설치를 먼저 해 주세요(bin\claude-statusline.mjs 없음).' }
node --check $statusScript; if ($LASTEXITCODE -ne 0) { throw '동봉 statusLine 스크립트 확인 실패' }
$command = 'node "' + ($statusScript -replace '\\', '/') + '"'
@{ statusLine = @{ type = 'command'; command = $command } } | ConvertTo-Json -Compress
```

- 출력된 `"statusLine": {…}` 항목을 `%USERPROFILE%\.claude\settings.json`의 최상위 객체에 1줄로 넣고 저장합니다(다른 항목은 그대로 둡니다). 1-C(개발자 link)도 같은 경로가 링크되므로 같은 줄을 씁니다.
- Pass: Claude Code를 새로 시작해 메시지를 한 번 보내면 상태줄에 `Claude · 5H …% · 7D …% left`가 보이고, Claude 키에 값이 나옵니다.
- 되돌리기: settings.json에서 그 `statusLine` 줄을 지웁니다. `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`은 덱 자신의 파일이라 남아 있어도 무해합니다.

## 고급 옵션 (선택)

아래는 기본 경로와 다른 위치를 쓰거나, 폴더 권한(ACL)을 더 강화하거나, 이미 쓰고 있는 statusLine에 미러를 넣을 때만 씁니다. 일반 설치에는 필요 없습니다. 이 단계는 저장소(`$repo`, 1-B 블록의 첫 줄)가 필요합니다.

## 고급 A. 사용자 지정 경로·ACL 강화 (`AI_STATUS_DECK_LOCAL_ROOTS`)

`tools\init-deck-dir.ps1 -PrepareRoots`가 4역할(덱·Claude·Codex·Gemini)의 로컬 고정 볼륨·정션·소유자·ACL을 검증하고, `tools\deck-env.ps1`이 그 결과(볼륨 GUID 경로)를 `AI_STATUS_DECK_LOCAL_ROOTS`로 **사용자(User) 범위**에 저장합니다. 손으로 쓴 `-Configuration`은 사용자 환경에서 거부됩니다(exit 40). 기본 위치와 다른 원본은 `-ClaudeDir`, `-CodexDir`, `-GeminiDir`로 지정합니다.

- **우선순위와 fail-closed:** 이 변수가 있으면(공백뿐인 값 제외) 기본 경로 대신 이 값만 씁니다. 값이 손상됐거나 스키마·경로 검증에 실패하면 해당 역할은 **기본 경로로 돌아가지 않고** 거부(fail-closed)되어 키에 값이 나오지 않으며, 플러그인은 덱 폴더도 만들지 않습니다. 기본 경로로 돌아가려면 아래 되돌리기로 변수를 지웁니다.
- **덱 경로는 고정입니다(커스텀 `deck` 미지원):** 플러그인과 Claude statusLine이 항상 같은 폴더를 보도록 `deck` 역할은 기본 위치 `%LOCALAPPDATA%\AIStatusDeck`만 허용합니다. `deck-env.ps1`은 다른 `-Path`를 exit 40 `custom_deck_unsupported`로 거부하고, 플러그인·statusLine도 기본 위치와 다른 명시 `deck`을 `deck_not_default`로 거부합니다. 이 고급 옵션으로 바꿀 수 있는 것은 Claude·Codex·Gemini 원본 위치와 덱 폴더의 ACL 강화입니다.
- 기록 폴더 `$rec`는 로컬 고정 드라이브에 있고, 정션이 없고, 본인 소유이며, 다른 사용자의 쓰기 권한이 없어야 합니다. 상위 폴더(`Documents`)도 본인 소유여야 하고, 다른 사용자에게 하위 폴더 삭제·권한 변경·소유권 가져오기 권한이 없어야 합니다. 아니면 exit 42 `unsafe_record_dir`입니다. 새로 만든 폴더가 거부되면 `init-deck-dir.ps1 -Path $rec -RecordDir $env:TEMP -Apply`로 권한을 강화한 뒤 다시 실행합니다.

```powershell
$rec = Join-Path $env:USERPROFILE 'Documents\ai-status-deck-install'
New-Item -ItemType Directory -Force $rec | Out-Null
function Get-DeckResult($Lines) { (@($Lines)[-1] -replace '^RESULT ', '') | ConvertFrom-Json }
$initDeck = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\init-deck-dir.ps1" -Apply -RecordDir $rec; if ($LASTEXITCODE -ne 0) { throw "덱 폴더 ACL 강화 실패: $($initDeck[-1])" }
$dry = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1"; if ($LASTEXITCODE -ne 0) { throw "dry run 실패: $($dry[-1])" }
$dry[-1]
```

- `init-deck-dir.ps1 -Apply`는 덱 폴더를 만들거나(이미 있으면 보존) 본인 전용 DACL로 강화하고 설치 기록을 남깁니다. 경로 값(볼륨 GUID 경로)은 출력하지 않습니다. 결과나 기록 파일을 외부에 공유하지 않습니다.
- dry run Pass: `"mode":"dry_run"`, `"roles":["deck","claude","codex","gemini"]`(없는 원본은 빠짐), 처음이면 `"would_change":true`

```powershell
$applied = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1" -Apply -RecordDir $rec; if ($LASTEXITCODE -ne 0) { throw "적용 실패: $($applied[-1])" }
$envRecord = (Get-DeckResult $applied).record
"기록 파일: $envRecord"
```

- 적용 Pass: exit 0, `"changed":true`, `"verified":true`. 같은 값을 다시 적용하면 `"changed":false`로 아무것도 바꾸지 않습니다.
- 하는 일: 같은 사용자의 실행은 하나의 배타 잠금을 씁니다(다른 실행 중이면 exit 46 `busy`). 이전 값(없었으면 "없었음")과 새 값의 SHA-256을 담은 **새** 기록 파일을 먼저 쓰고(16 KiB 초과 시 exit 42 `record_too_large`), 쓰기 직전에 현재 값을 다시 비교하며(그사이 바뀌면 exit 43), 저장한 뒤 다시 읽어 확인합니다.
- 실패 코드: 40 설정 값 거부, 41 루트 검증 실패, 42 기록 폴더·기록 문제, 43 그사이 값 변경, 44 읽기·기록·저장·확인 읽기 실패, 46 다른 실행 중 또는 잠금 폴더 문제, 47 예상하지 못한 오류. 어떤 실패든 마지막 줄은 `RESULT`입니다.
- **새 환경 상속:** User 환경변수는 바꾼 뒤 **새로 시작한** 프로그램만 받습니다. 적용하거나 되돌린 뒤에는 Stream Deck 앱을 완전히 종료하고 다시 실행하고, Claude Code는 새 PowerShell 창에서 시작합니다. 가장 확실한 방법은 로그아웃 후 다시 로그인하거나 재부팅하는 것입니다. (이 고급 옵션을 쓰지 않는 무설정 설치에는 해당하지 않습니다.)
- 되돌리기: 이번 적용이 쓴 값이 그대로일 때만 이전 값을 복원합니다. 원래 값이 없었으면 변수를 지워 무설정 기본 경로로 돌아갑니다. 적용 뒤 누군가 값을 바꿨으면 exit 43으로 멈추고 아무것도 바꾸지 않습니다.

```powershell
if (-not $envRecord) { $envRecord = Read-Host '고급 A 적용 RESULT의 record 경로를 붙여 넣으세요' }
$undo = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1" -Rollback -RecordFile $envRecord; if ($LASTEXITCODE -ne 0) { throw "되돌리기 중단: $($undo[-1])" }
$undo[-1]
```

## 고급 B. 기존 statusLine 패치 (이미 statusLine을 쓰는 경우)

이미 자기 `statusline-command.js`를 statusLine으로 쓰고 있으면 2단계의 동봉 스크립트로 바꾸지 않고, 그 스크립트에 검토된 fail-open 미러 호출을 넣습니다. 절차·검증·되돌리기는 [`PART_B_CHECKLIST.md`](PART_B_CHECKLIST.md)의 B-1(`tools\partb\apply-claude-mirror.ps1`, dry run 후 `-Apply`, 백업·해시 확인·롤백 포함)을 따릅니다.

- **무설정으로 동작:** `AI_STATUS_DECK_LOCAL_ROOTS`가 없거나 공백이면 미러는 기본 경로(`%USERPROFILE%\.claude`의 미러 모듈, `%LOCALAPPDATA%\AIStatusDeck`)를 씁니다. 고급 A는 필요 없습니다. 기본 경로도 시스템 드라이브·정션·실제 경로 검사를 그대로 통과해야 합니다.
- 명시 설정이 있으면 올바른 볼륨 GUID 경로가 필요합니다. 덱 폴더의 실제 경로와 볼륨·파일 ID가 기본 덱과 일치할 때만 기록합니다.
- 미러는 폴더를 만들지 않습니다. 덱 폴더는 Claude 키가 보일 때 1단계의 플러그인이 만듭니다. 실패해도 statusLine 출력에 영향을 주지 않습니다(fail-open, 150 ms 예산).
