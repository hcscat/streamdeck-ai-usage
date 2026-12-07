# AI 상태덱 설치 가이드 (무설정)

**무설정(Zero-config) 2단계**로 설치합니다. ① Orca 브리지 설치 → ② Stream Deck 플러그인 설치. PowerShell 스크립트(`tools\` 아래) 실행, 환경변수 등록, 앱 재시작을 위한 로그아웃·재부팅은 **필요 없습니다**. 브리지와 플러그인은 Windows가 모든 앱에 주는 `LOCALAPPDATA`·`USERPROFILE`에서 아래 기본 경로를 스스로 찾습니다.

| 역할 | 기본 경로 | 쓰는 쪽 / 읽는 쪽 |
|---|---|---|
| 덱 상태 | `%LOCALAPPDATA%\AIStatusDeck` (`state.json`, `claude-usage.json`) | Orca 브리지가 씀(폴더가 없으면 1개만 만듦) / Stream Deck이 읽음 |
| Codex 사용량 | `%USERPROFILE%\.codex` (`sessions\…\rollout-*.jsonl`) | Codex CLI가 씀 / Stream Deck이 읽기만 함 |
| Gemini 사용량 | `%USERPROFILE%\.gemini\antigravity-cli\quota-mirror` (`quota-snapshot.json`) | `local.agy-usage` 미러가 씀 / Stream Deck이 읽기만 함 |
| Claude 사용량 원본 | `%USERPROFILE%\.claude` | Claude Code statusLine 미러(고급 B)만 사용 |

- **보안 경계:** 출하 코드는 외부 프로세스(`child_process`) 0건·외부 통신 0건을 유지합니다. Node 내장 API로는 폴더 권한(DACL·소유자)을 읽을 수 없으므로, 무설정 모드는 Windows `%LOCALAPPDATA%` 사용자 프로필 기본 ACL(현재 사용자·SYSTEM·Administrators만 쓰기 가능)을 신뢰합니다. 추가 ACL 강화를 원하는 환경만 선택적으로 `init-deck-dir.ps1`(고급 A)을 사용합니다.
- 기본 경로도 매번 검사한 뒤에만 읽고 씁니다. ① 첫 파일 접근 전에 경로가 로컬 드라이브 문자 경로이고 그 문자가 **Windows 시스템 드라이브**(보통 `C:`, 고정 로컬 디스크)인지 확인합니다. 네트워크·매핑·`subst`·이동식 드라이브와 UNC·장치 경로는 파일에 손대기 전에 거부합니다. ② 드라이브 루트가 Windows 폴더와 같은 볼륨인지, 드라이브 루트부터 정션·심볼릭 링크가 없는지, 실제 경로가 표기와 같은지 확인합니다. 하나라도 어긋나면 그 키는 값 없이 오류 코드만 표시합니다. 프로필(`%LOCALAPPDATA%`)을 시스템 드라이브가 아닌 곳으로 옮긴 PC는 고급 A가 필요합니다.
- 브리지는 덱 폴더가 없을 때 **`%LOCALAPPDATA%\AIStatusDeck` 하나만** 만듭니다. 상위 폴더(`%LOCALAPPDATA%`)가 이미 있고 같은 검사를 통과해야 하며, 비재귀로 마지막 폴더만 만들고, 만든 직후 정션 여부와 상위와 같은 볼륨인지 다시 검사한 뒤에만 `state.json`을 씁니다. 폴더 밖이나 다른 파일에는 쓰지 않습니다.
- Codex·Gemini 키는 각 도구가 위 경로에 파일을 남겨야 값이 나옵니다. Claude 키는 Claude Code 설정(`%USERPROFILE%\.claude\settings.json`)에 `statusLine` **1줄**이 등록돼 있고 그 statusLine에 미러를 설치(고급 B)해야 값이 나옵니다. 미러는 고급 A 없이 같은 기본 경로(`%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`)에 씁니다. 값이 없으면 키에 `--`가 표시됩니다.
- 준비물: 일반 사용자는 Orca, Stream Deck 앱, 배포받은 `.streamDeckPlugin` 파일, 브리지 폴더(`bridge/`)만 있으면 됩니다. 개발자는 여기에 `streamdeck` CLI, Node.js 24, 이 저장소가 필요합니다. 아래 명령은 PowerShell 창에서 저장소(또는 브리지 폴더가 든 배포 폴더) 루트로 이동한 뒤 위에서부터 붙여 넣습니다. 외부 명령마다 `$LASTEXITCODE`를 확인해 실패하면 `throw`로 멈춥니다.

```powershell
$ErrorActionPreference = 'Stop'
$repo = (Get-Location).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo 'bridge\orca-plugin.json') -PathType Leaf)) {
  throw 'bridge\orca-plugin.json이 있는 배포 또는 저장소 폴더에서 실행해 주세요.'
}
```

## 1. Orca 브리지 설치

브리지(`bridge/`, id `ai-status-bridge`)가 요청하는 **Orca API 권한**은 `workspace:read`와 `agent:read` 두 개뿐입니다. Orca 안에서 프로젝트·에이전트 상태를 읽기만 하고, Orca의 쓰기·터미널·에이전트 실행·네트워크 API 권한은 없습니다(TC-X03).

이와 별개로 실행 방식 `trusted-worker`는 브리지를 Orca 호스트의 별도 Node.js 프로세스로 실행하며, 그 프로세스는 **운영체제(OS) 권한**으로는 로그인한 사용자 계정과 같은 파일 접근 권한을 가집니다. Orca 승인 화면의 권한 목록은 Orca API 범위이지 OS 파일 권한의 한계가 아닙니다. 그래서 브리지 코드는 스스로 범위를 제한합니다. 파일 쓰기는 `%LOCALAPPDATA%\AIStatusDeck\state.json`(과 같은 폴더의 임시 파일) 하나뿐이고, 폴더는 `%LOCALAPPDATA%\AIStatusDeck` 하나만 만들며, 외부 프로세스·네트워크·Orca 런타임 파일은 쓰지 않습니다(TC-X01, X02, Z16, Z22). 먼저 저장소 검증을 돌립니다.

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

- Pass: 목록에 `local.ai-status-bridge`가 보이고 상태가 오류가 아닙니다. Orca 상태 표시줄의 `◧ Deck N` 툴팁에 `state.json 기록됨`이 보이고, `%LOCALAPPDATA%\AIStatusDeck\state.json`이 15초마다 갱신됩니다(파일 수정 시각으로 확인).
- 툴팁의 `state.json 미기록 (코드)`에서 원인을 확인할 수 있습니다. `create_parent_missing`은 `%LOCALAPPDATA%` 폴더가 없는 경우입니다. `reparse_point`는 경로에 정션이나 심볼릭 링크가 있는 경우이며, `drive_not_fixed`는 시스템 드라이브와 일치하지 않는 경우입니다. `system_drive_unknown`은 시스템 변수가 서로 다르거나 `SystemRoot`·`windir`를 통해 시스템 볼륨을 확인할 수 없는 경우입니다. `remote_volume`은 네트워크 연결 경로, `create_EACCES`·`create_EPERM`은 폴더 생성 권한 부족, `create_verify_volume`은 생성한 폴더의 볼륨 불일치를 뜻합니다. `deck_not_default`는 명시 설정이 기본 덱과 다른 경우이고 `dry_run_no_folder`는 경로를 정할 수 없는 경우입니다. 브리지는 15초마다 다시 시도합니다.
- 되돌리기: 플러그인 키는 `orca plugin list`에 보이는 값을 씁니다. 브리지가 만든 `%LOCALAPPDATA%\AIStatusDeck`과 `state.json`은 덱 자신의 파일이라 남아 있어도 무해합니다.

```powershell
orca plugin uninstall local.ai-status-bridge --json; if ($LASTEXITCODE -ne 0) { throw '브리지 제거 실패' }
```

## 2. Stream Deck 플러그인 설치

플러그인은 `%LOCALAPPDATA%\AIStatusDeck\state.json`과 위 표의 사용량 파일을 기본 경로에서 자동으로 읽습니다. 설치 경로는 두 가지입니다. 일반 사용자는 2-A, 개발자는 2-B를 따릅니다.

### 2-A. 일반 사용자: `.streamDeckPlugin` 패키지 설치

배포자에게 받은 `local.ai-status-deck.streamDeckPlugin` 파일을 **더블클릭**합니다. Stream Deck 앱이 설치 확인 창을 띄우고, 확인하면 플러그인이 설치됩니다. 개발 환경(Node.js, `npm`, `streamdeck` CLI), 저장소, `streamdeck link`는 필요 없습니다.

- 업데이트: 새 버전의 `.streamDeckPlugin` 파일을 다시 더블클릭하면 덮어써 설치됩니다.
- 제거: Stream Deck 앱의 플러그인 관리(환경설정 → 플러그인)에서 `AI Status Deck`을 제거합니다.
- 파일은 신뢰할 수 있는 배포자에게서만 받습니다. 패키지는 아래 2-A-1의 절차로 만든 것이어야 합니다.

#### 2-A-1. 배포자: 패키지 만들기 (`streamdeck pack`)

배포자는 저장소에서 빌드·검증한 뒤 `streamdeck pack`으로 `.streamDeckPlugin` 파일을 만들어 전달합니다. `pack`은 검증을 다시 실행하고, 실패하면 파일을 만들지 않습니다.

```powershell
$dist = Join-Path $env:TEMP 'ai-status-deck-dist'
New-Item -ItemType Directory -Force $dist | Out-Null
Push-Location "$repo\streamdeck"
npm ci; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm ci 실패' }
npm run typecheck; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'typecheck 실패' }
npm run build; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'build 실패' }
streamdeck validate local.ai-status-deck.sdPlugin; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck validate 실패' }
streamdeck pack local.ai-status-deck.sdPlugin --output $dist --force; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck pack 실패' }
Pop-Location
"패키지: $(Join-Path $dist 'local.ai-status-deck.streamDeckPlugin')"
```

- 만든 파일 하나(`local.ai-status-deck.streamDeckPlugin`)만 전달합니다. Orca 브리지는 별도이므로 받는 사람은 1단계(브리지 폴더 설치)도 해야 합니다.

### 2-B. 개발자 / 로컬 소스 연결 (`streamdeck link`)

저장소 소스를 직접 빌드해 Stream Deck 앱에 연결하는 개발자용 경로입니다. 일반 사용자는 2-A를 씁니다.

```powershell
Push-Location "$repo\streamdeck"
npm ci; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm ci 실패' }
npm run typecheck; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'typecheck 실패' }
npm run build; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'build 실패' }
streamdeck validate local.ai-status-deck.sdPlugin; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck validate 실패' }
Pop-Location
```

- `npm ci`는 `package-lock.json`을 그대로 설치합니다(`ignore-scripts=true`). typecheck는 에러 0이어야 합니다. build는 PI 파일 해시를 먼저 검증한 뒤 `bin/plugin.js`를 만듭니다.

처음에는 플러그인 폴더를 Stream Deck 앱에 연결합니다(개발자 전용, 2-A로 설치한 PC에서는 하지 않습니다).

```powershell
Push-Location "$repo\streamdeck"
streamdeck link local.ai-status-deck.sdPlugin; if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'streamdeck link 실패' }
Pop-Location
```

이미 연결돼 있으면(다시 빌드한 경우) 플러그인만 다시 시작합니다.

```powershell
streamdeck restart local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'streamdeck restart 실패' }
```

### 키 배치와 확인 (2-A·2-B 공통)

1. Stream Deck 앱에서 Neo의 `ORCA` 폴더(또는 원하는 페이지)를 엽니다. 프로젝트 키 4개에 "AI Status Deck → 프로젝트 상태", 사용량 키 3개에 "AI Status Deck → AI 사용량" 액션을 놓습니다.
2. 프로젝트 키를 선택하면 오른쪽 속성 창에 **프로젝트 드롭다운**이 나옵니다. 목록은 `state.json`의 로컬 프로젝트 이름이고, 저장되는 값은 불투명 키(`local::ws_…`)입니다. 설정은 속성 창만 저장하고, 플러그인은 읽기만 합니다.
   - `Orca 브리지 연결 대기 중...`만 보이면 1단계 Pass 항목(상태 표시줄 툴팁)을 확인합니다.
   - 목록이 바뀌면 열어 둔 속성 창에도 자동 반영됩니다. 새로 고침 버튼으로 다시 불러올 수도 있습니다.
   - 프로젝트가 Orca에서 사라지면 저장한 키는 `목록에 없음` 아래에 마지막 이름으로 남고, 키에는 그 이름과 `미확인`이 표시됩니다.
   - 프로젝트 이름이 Orca에서 바뀌면 최신 이름은 플러그인 메모리에서만 유지됩니다. 플러그인을 다시 시작한 뒤 그 프로젝트가 목록에 없으면, 속성 창에서 마지막으로 선택할 때 저장한 이름이 표시될 수 있습니다.
3. 필요하면 **별칭**(최대 6자, 권장 4~6자)을 입력합니다. 비우면 프로젝트 이름이 키에 나옵니다.
4. Pass:
   - 4키 모두 선택한 프로젝트 이름(또는 별칭)과 상태(`작업중`·`확인필요`·`완료`·`대기`)를 보여 줍니다.
   - AI 사용량 키는 잔여량 구간 색(표시된 잔여 % 기준 51% 이상 녹색, 20~50% 노랑, 19% 이하 빨강, 리셋·값 없음은 진회색)으로 보입니다. 오래된 값은 흐리게 하지 않고 점선 테두리와 `N분 전`으로 표시합니다.
   - 짧게 누르면 `5h ↔ 7d`, 길게 누르면 `남음 ↔ 사용`이 바뀌어도 배경색 기준(잔여량)은 그대로입니다.
5. 되돌리기: 키의 액션을 Stream Deck 앱에서 지웁니다. 2-A로 설치했으면 Stream Deck 앱에서 플러그인을 제거합니다. 2-B(개발자)로 연결했으면 다음을 실행해 연결을 끊습니다.

```powershell
streamdeck unlink local.ai-status-deck; if ($LASTEXITCODE -ne 0) { throw 'streamdeck unlink 실패' }
```

## 고급 옵션 (선택)

아래는 기본 경로와 다른 위치를 쓰거나, 폴더 권한(ACL)을 더 강화하거나, Claude 사용량 미러를 설치할 때만 씁니다. 일반 설치에는 필요 없습니다.

## 고급 A. 사용자 지정 경로·ACL 강화 (`AI_STATUS_DECK_LOCAL_ROOTS`)

`tools\init-deck-dir.ps1 -PrepareRoots`가 4역할(덱·Claude·Codex·Gemini)의 로컬 고정 볼륨·정션·소유자·ACL을 검증하고, `tools\deck-env.ps1`이 그 결과(볼륨 GUID 경로)를 `AI_STATUS_DECK_LOCAL_ROOTS`로 **사용자(User) 범위**에 저장합니다. 손으로 쓴 `-Configuration`은 사용자 환경에서 거부됩니다(exit 40). 기본 위치와 다른 원본은 `-ClaudeDir`, `-CodexDir`, `-GeminiDir`로 지정합니다.

- **우선순위와 fail-closed:** 이 변수가 있으면(공백뿐인 값 제외) 기본 경로 대신 이 값만 씁니다. 값이 손상됐거나 스키마·경로 검증에 실패하면 해당 역할은 **기본 경로로 돌아가지 않고** 거부(fail-closed)되어 키에 값이 나오지 않습니다. 기본 경로로 돌아가려면 아래 되돌리기로 변수를 지웁니다.
- **덱 경로는 고정입니다(커스텀 `deck` 미지원):** Orca는 플러그인 워커에 정해진 환경변수 허용 목록(`LOCALAPPDATA`, `USERPROFILE`, `SystemRoot` 등)만 전달하므로 브리지는 이 변수를 받지 못하고 항상 기본 덱 경로 `%LOCALAPPDATA%\AIStatusDeck`에 씁니다. 그래서 `deck` 역할은 항상 이 기본 위치입니다. `deck-env.ps1`은 다른 `-Path`를 exit 40 `custom_deck_unsupported`로 거부하고, Stream Deck·Claude 미러 읽기도 기본 위치와 다른 명시 `deck`을 `deck_not_default`로 거부합니다(브리지와 읽는 쪽이 서로 다른 폴더를 보는 일이 없음). 이 고급 옵션으로 바꿀 수 있는 것은 Claude·Codex·Gemini 원본 위치(`-ClaudeDir`, `-CodexDir`, `-GeminiDir`)와 덱 폴더의 ACL 강화입니다.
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
- 하는 일:
  - 로그인 세션이나 `-Path`가 달라도 같은 사용자는 Windows의 기본 로컬 앱 데이터 아래 `AIStatusDeck` 폴더에서 하나의 배타 잠금을 씁니다. 실행이 끝나면 잠금 파일은 지워집니다. 다른 실행이 잠금을 잡고 있으면 exit 46 `busy`, 기본 폴더가 기록 폴더 기준에 맞지 않으면 exit 46 `lock_unavailable`입니다.
  - 이전 값이 커서 기록이 16 KiB(되돌리기 상한)를 넘으면 값도 기록도 바꾸지 않고 exit 42 `record_too_large`로 멈춥니다.
  - 이전 값(없었으면 "없었음"), 새 값의 SHA-256, 저장소 식별(사용자 SID)을 담은 **새** 기록 파일을 먼저 씁니다.
  - 쓰기 직전에 현재 값을 다시 비교합니다. 그사이 바뀌었으면 exit 43으로 멈추고 쓰지 않습니다.
  - 값을 저장한 뒤 다시 읽어 확인합니다.
- 실패 코드: 40 설정 값 거부, 41 루트 검증 실패, 42 기록 폴더·기록 문제, 43 그사이 값 변경, 44 읽기·기록·저장·확인 읽기 실패, 46 다른 실행 중 또는 잠금 폴더 문제, 47 예상하지 못한 오류. 어떤 실패든 마지막 줄은 `RESULT`입니다.
  - 기록을 쓴 뒤의 44에는 `RESULT`에 `record`가 있습니다. 아래 되돌리기에 그 경로를 그대로 씁니다. 기록을 쓰기 전의 44(`read_failed`, `record_failed`)는 아무것도 바꾸지 않았습니다.
- **새 환경 상속:** User 환경변수는 바꾼 뒤 **새로 시작한** 프로그램만 받습니다. 적용하거나 되돌린 뒤에는 Stream Deck 앱을 완전히 종료하고 시작 메뉴에서 다시 실행합니다. Claude Code는 **새 PowerShell** 창에서 시작합니다. 가장 확실한 방법은 로그아웃 후 다시 로그인하거나 재부팅하는 것입니다. (이 고급 옵션을 쓰지 않는 무설정 설치에는 해당하지 않습니다.)
- 되돌리기: 이번 적용이 쓴 값이 그대로일 때만 이전 값을 복원합니다. 원래 값이 없었으면 변수를 지워 무설정 기본 경로로 돌아갑니다.

```powershell
if (-not $envRecord) { $envRecord = Read-Host '고급 A 적용 RESULT의 record 경로를 붙여 넣으세요' }
$undo = & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\deck-env.ps1" -Rollback -RecordFile $envRecord; if ($LASTEXITCODE -ne 0) { throw "되돌리기 중단: $($undo[-1])" }
$undo[-1]
```

- 적용 뒤 누군가 값을 바꿨으면 exit 43으로 멈추고 아무것도 바꾸지 않습니다. 다시 실행하면 `"already":true`입니다.
- 되돌리기는 적용과 **같은 기록 폴더 기준**을 씁니다. 기록 파일을 `$rec`에 둔 채 실행합니다. 권한과 크기는 읽기에 쓰는 핸들에서 확인하고, 비교용 핸들로 경로의 파일 ID를 대조합니다.
- 기록 폴더나 그 상위 폴더를 다른 사용자가 바꿀 수 있거나, 기록 파일에 다른 사용자의 쓰기 권한이 있거나, 16 KiB를 넘거나, 형식이 다르거나, 다른 저장소의 기록이면 exit 42로 거부합니다. 되돌린 뒤에도 위의 "새 환경 상속"처럼 앱을 다시 시작합니다.

## 고급 B. Claude 사용량 미러 (statusLine)

Claude 사용량 키는 Claude Code statusLine이 넘겨주는 사용량을 `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`에 미러링해야 값이 나옵니다. 지원 범위는 다음과 같습니다.

1. **statusLine 등록(사용자 1줄):** Claude Code는 설정에 등록된 statusLine 명령에만 사용량을 넘겨줍니다. `%USERPROFILE%\.claude\settings.json`에 `statusLine` 항목 **1줄**이 있어야 합니다. 예: `"statusLine": { "type": "command", "command": "node <statusline-command.js의 전체 경로>" }` (이미 statusLine을 쓰고 있으면 그대로 둡니다). 이 등록은 Claude Code 설정이라 이 저장소가 대신하지 않습니다.
2. **미러 설치:** 그 `statusline-command.js`에 미러 호출을 넣습니다. 절차·검증·되돌리기는 [`PART_B_CHECKLIST.md`](PART_B_CHECKLIST.md)의 B-1(`tools\partb\apply-claude-mirror.ps1`, dry run 후 `-Apply`)을 따릅니다.

- **무설정으로 동작:** `AI_STATUS_DECK_LOCAL_ROOTS`가 없거나 공백이면 미러는 기본 경로(`%USERPROFILE%\.claude`의 미러 모듈, `%LOCALAPPDATA%\AIStatusDeck`)를 씁니다. 고급 A는 필요 없습니다. 기본 경로도 시스템 드라이브·정션·실제 경로 검사를 그대로 통과해야 합니다.
- 명시 설정이 있으면 올바른 볼륨 GUID 경로가 필요합니다. 덱 폴더의 실제 경로와 볼륨·파일 ID가 기본 덱과 일치할 때만 기록합니다.
- 미러는 폴더를 만들지 않습니다. 덱 폴더는 1단계의 브리지가 만듭니다. 실패해도 statusLine 출력에 영향을 주지 않습니다(fail-open, 150 ms 예산).

## 고급 C. 이전 검증판(Phase 0)으로 되돌리기 (운영자용)

Phase 1 빌드에 문제가 있을 때만 씁니다. 작업 트리의 플러그인 폴더에는 이미 Phase 1이 들어 있어서, 지금 복사하면 Phase 1을 백업하게 됩니다. 그래서 **이전 검증판(커밋 `26a82da`, Phase 0)**을 작업 트리 밖의 별도 복구 폴더에 풀어 빌드하고 검증해 둡니다. 작업 트리는 덮어쓰지 않습니다. 복구 폴더는 고급 A의 기록 폴더 `$rec` 아래에 만듭니다.

```powershell
if (-not $rec) { $rec = Join-Path $env:USERPROFILE 'Documents\ai-status-deck-install'; New-Item -ItemType Directory -Force $rec | Out-Null }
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
- Phase 0 코드는 무설정 기본 경로를 모르므로 `AI_STATUS_DECK_LOCAL_ROOTS`(고급 A)가 있어야 값을 읽습니다.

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

- Pass: build exit 0, `✔ Validation successful`, `bin\plugin.js` 있음, manifest에 Phase 0의 `render-test` 액션 있음. 이 확인이 모두 끝나야 아래 링크 전환으로 넘어갑니다.
- `26a82da`에는 `package-lock.json`이 없어서 `npm install`을 씁니다. 직접 의존성은 `package.json`에 정확한 버전으로 고정돼 있습니다. Phase 0 코드의 타입 경고가 출력될 수 있지만 build exit 0이면 됩니다.
- 위에서 검증한 복구 폴더를 다시 확인한 뒤 링크를 바꿉니다. 작업 트리는 건드리지 않습니다. 새 빌드로 돌아갈 때는 2단계의 링크 절차로 `$repo\streamdeck\local.ai-status-deck.sdPlugin`을 다시 연결합니다.

```powershell
if (-not $prevPlugin) { $prevPlugin = Read-Host '고급 C에서 출력된 이전 검증판 복구 폴더 경로를 붙여 넣으세요' }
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
