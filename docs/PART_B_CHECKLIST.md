# Part B 실행 체크리스트 (주인님 승인 후 실행)

Phase 0에서는 아래 단계를 **하나도 실행하지 않았습니다**. 준비물과 스크립트만 저장소에 있고, 스크립트는 `.tmp/` 아래 임시 폴더에서만 테스트했습니다(TC-T01~T15).

- 경로 표기: `%USERPROFILE%`, `%LOCALAPPDATA%`, `%APPDATA%`. 아래에서 저장소 루트를 `$repo`로 씁니다.
- 실행 위치: 반드시 **주인님의 일반 PowerShell**에서 실행합니다. 이 PC는 도구 샌드박스 셸에서 `%LOCALAPPDATA%`에 설치하면 실제 프로세스에서 보이지 않았던 이력이 있습니다. Claude Code에서는 프롬프트에 `! <명령>`을 입력합니다.
- 모든 스크립트는 마지막 줄에 `RESULT {json}`을 출력하고, 종료 코드로 성공과 실패를 구분합니다. 0이 아니면 그 자리에서 멈춥니다.

```powershell
# 저장소 루트에서 실행합니다.
$repo = (Get-Location).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo 'docs\PART_B_CHECKLIST.md') -PathType Leaf)) {
    throw '저장소 루트에서 실행해 주세요.'
}
```

## B-0. 출력 폴더 초기화 (설치 단계에서 명시적으로)

Claude 미러는 `%LOCALAPPDATA%\AIStatusDeck` 폴더를 **만들지 않습니다**(TC-S11, TC-L04). 무설정 설치에서는 Orca 브리지가 상위 폴더 검사 후 이 폴더 하나만 만듭니다(TC-B11, Z09). 이 단계는 그 폴더의 소유자·DACL 강화와 설치 기록이 필요할 때 씁니다.

```powershell
& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\init-deck-dir.ps1"          # 1) 확인만: exists=false 예상
$rec = "$env:USERPROFILE\Documents\ai-status-deck-install"; New-Item -ItemType Directory -Force $rec | Out-Null
& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\init-deck-dir.ps1" -Apply -RecordDir $rec   # 2) 생성(또는 기존 폴더 보존) + DACL 강화, 설치 기록 저장
```

- 하는 일:
  - 로컬 **고정** 드라이브인지(네트워크·이동식 드라이브 거부), 경로의 모든 구성요소에 정션·symlink가 없는지 확인합니다. 이 폴더가 Stream Deck 플러그인과 Claude 미러의 운영 루트입니다(PLAN 6.2).
  - 폴더가 **이미 있으면** 지우지도 비우지도 않습니다. 기존 폴더 소유자가 현재 사용자와 다르면 중단합니다. 하위 항목의 정션·소유권, 운영 파일의 제3자 명시적 쓰기 ACE도 검사합니다(exit 31·33·35). 바꾸기 전의 ACL(SDDL)을 설치 기록에 남깁니다.
  - 그다음 DACL을 상속 차단으로 바꿉니다. 허용 항목은 현재 사용자·SYSTEM·Administrators의 FullControl 3개뿐이고, 소유자가 현재 사용자인지 확인합니다.
  - 설치 기록(`ai-status-deck-init-<시각>-<guid>.json`: 경로, 새로 만들었는지, 이전 SDDL)은 ACL을 바꾸기 전에 `-RecordDir`에 씁니다. `RESULT`의 `record`가 그 경로입니다.
- Pass 기준: exit 0, `RESULT`에 `"ok":true`, `"owner_ok":true`, `"extra_writers":[]`, `"inheritance_protected":true`
- 실패 코드: 30 UNC·로컬 고정 드라이브 아님, 31 정션(경로 또는 하위 항목), 32 상위 폴더 없음, 33·34 DACL 미달, 35 하위 항목 소유자 또는 운영 파일의 명시적 쓰기 권한 미달
- 되돌리기(이번 설치가 바꾼 것만, 무조건 재귀 삭제 없음):
  ```powershell
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\init-deck-dir.ps1" -Rollback -RecordFile '<RESULT의 record 경로>'
  ```
  - 이번에 **새로 만든** 폴더: 안에 덱 자신의 파일(`state.json`, `claude-usage.json`, 그 임시 파일)만 있을 때만 그 파일들과 폴더를 지웁니다. 다른 항목이 있으면 폴더를 그대로 두고 exit 36으로 멈춥니다.
  - **원래 있던** 폴더: 저장한 ACL만 되돌리고 파일은 건드리지 않습니다(TC-T09).

### 운영 루트 승인

초기화 후 덱·Claude·Codex·Gemini의 경로를 확인합니다. 기본 위치와 다른 원본은 `-ClaudeDir`, `-CodexDir`, `-GeminiDir`로 명시합니다. 결과에 경로가 포함되므로 콘솔에 출력하거나 외부로 공유하지 않습니다.

```powershell
$rootLines = & powershell -NoProfile -File "$repo\tools\init-deck-dir.ps1" -PrepareRoots
if ($LASTEXITCODE -ne 0) { throw '운영 루트 검증 실패' }
$rootResult = ($rootLines[-1] -replace '^RESULT ', '') | ConvertFrom-Json
$env:AI_STATUS_DECK_LOCAL_ROOTS = $rootResult.configuration | ConvertTo-Json -Compress
```

Stream Deck·Orca·Claude를 이 설정을 상속하는 환경에서 시작합니다. 일반 실행에도 적용하려면 이전 값을 보관한 뒤 사용자 환경 저장을 별도로 승인받고 앱을 다시 시작합니다(Phase 1: `tools\deck-env.ps1`, [PHASE1_SETUP.md](PHASE1_SETUP.md) 1단계). 제거할 때는 보관한 값을 복원합니다. 런타임은 고정 볼륨 GUID 경로만 사용하므로, 드라이브 문자 환경변수만으로는 파일이나 감시를 열지 않습니다.

## B-1. Claude 사용량 미러 적용 (TC-P01, P02)

### 사전 확인
- [ ] 동등성 테스트 통과: `cd $repo; node --test --test-name-pattern="TC-L" test/` 결과 전부 Pass
- [ ] 적용할 변경 검토: `integrations/claude-statusline/statusline-command.patch`
  - 추가 131줄, 삭제와 수정 0줄. 헬퍼 함수 블록 130줄과 호출 1줄입니다. 미러 모듈은 `ai-status-deck-usage-mirror.mjs`(ESM)입니다.
  - 호출 위치는 `await Promise.all([printed, orcaP]);` 바로 다음, `process.exit(0)` 직전입니다. 화면 출력과 Orca 포워딩이 끝난 뒤에만 실행됩니다(ThinkLine은 출력 전에 이미 끝남).
  - 파싱된 객체의 두 창에서 사용률과 리셋 시각만 전달합니다. 사용할 창이 없으면 모듈을 읽지 않습니다.
  - **150 ms 비동기 대기 범위:**
    - 헬퍼는 150 ms 타이머를 **먼저** 만들고, 실제 작업은 다음 마이크로태스크에서 시작합니다. 그래서 경쟁(race)이 생기기 전 파일 접근은 0건입니다(TC-L12).
    - 읽기 전용 핸들에서 파일의 일반 파일 여부·동일성·크기(최대 256 KiB)를 확인합니다. 고정한 SHA-256과 일치할 때만 `data:` URL로 로드합니다.
    - 출력 뒤부터 종료까지 동기 파일 호출 0건을 실측했고, I/O가 멈춰도 종료가 150 ms 남짓만 늦어집니다(TC-L11).
    - 150 ms가 지나면 프로세스가 끝나면서 쓰기가 중간에 잘릴 수 있습니다. rename은 원자적이라 이전 `claude-usage.json`은 손상되지 않고, 남은 자기 임시 파일은 다음 실행이 10분 뒤 정리합니다(TC-L13).
    - 타이머는 제출된 I/O를 취소하거나 Node 모듈 평가 및 운영체제 종료를 제어하지 않습니다.
- [ ] 원본 전체 해시 확인: diff는 아래 해시의 원본으로 만들었습니다. 다르면 중단하고 `patch.mjs`로 diff를 다시 만들어 검토합니다.
  ```
  72851A6CB2A09B29A9189BC78A6C8E1F260495F8EC9DBADA0F3AA5231496159A
  ```

### 적용 (스크립트: `tools/partb/apply-claude-mirror.ps1`)

```powershell
$h = '72851A6CB2A09B29A9189BC78A6C8E1F260495F8EC9DBADA0F3AA5231496159A'
& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\partb\apply-claude-mirror.ps1" -ExpectedSha256 $h            # 1) dry run: 대상 두 파일은 안 바꿈 (staging 폴더는 만듦)
& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\partb\apply-claude-mirror.ps1" -ExpectedSha256 $h -Apply     # 2) 적용
```

- **dry run도 staging 폴더를 만듭니다.** `%USERPROFILE%\.claude\.ai-status-deck-stage-<시각>-<guid>` 안에 백업, 패치본, `change.diff`, `manifest.json`(state `planned`)이 생깁니다. 바뀌지 않는 것은 대상 두 파일(`statusline-command.js`, 미러 모듈)뿐입니다. 검토 뒤 필요 없으면 그 staging 폴더는 지워도 됩니다.

스크립트가 하는 일과 중단 조건:

| 단계 | 내용 | 실패 시 exit |
|---|---|---|
| 0 | 대상 존재, `.claude`와 대상에 정션 없음, **전체 SHA-256** 일치 (staging 전에 확인) | 10 |
| 1 | 실행마다 고유한 staging 폴더 `%USERPROFILE%\.claude\.ai-status-deck-stage-<시각>-<guid>` (대상과 같은 볼륨) | |
| 2 | `statusline-command.js` 백업, 기존 미러 모듈이 있으면 백업 + 해시, 없으면 "없었음" 기록 | 11 |
| 3 | `patch.mjs`로 staging에 패치본 생성. 종료 코드 0만 허용. 같은 실경로·기존 출력은 patch.mjs가 거부 | 11 |
| 4 | `git diff --no-index`는 **exit 1(차이 있음)만 허용**합니다. 0이나 2 이상이면 중단합니다. 추가 줄 수가 `.patch`와 같고 삭제 0줄이어야 합니다 | 12, 13 |
| 5 | `node --check` 구문 검사 | 14 |
| 6 | 미러 모듈 사본 해시 = 저장소 파일 해시 | 14 |
| 7 | 원본 해시 **재확인**(실행 중 바뀌었으면 중단) | 15 |
| 8 | `manifest.json`에 두 파일의 예상 전/후 SHA-256 기록(state `planned`) | |
| 9 | `-Apply`일 때만: 교체 **전에** state `applying`을 원자적으로 기록하고, 두 대상을 전 해시와 다시 대조 | 15 |
| 10 | 미러 모듈 먼저, 그다음 statusline을 같은 볼륨 원자적 교체(`[IO.File]::Replace` / `Move`)하고 해시 검증 | 16 |
| 11 | state `applied`를 원자적으로 기록 | 17 |

10·11단계에서 멈추면 state는 `applying`으로 남습니다. 롤백 스크립트는 state가 무엇이든 디스크의 실제 파일을 manifest 해시와 대조해 이미 바뀐 부분만 되돌립니다(TC-T10, T11).

### 확인 (Pass 기준)
- [ ] 새 Claude Code 세션에서 1줄 상태줄(`<모델> in <폴더> | ctx N% | 5h:N% 7d:N%`)과 ThinkLine 2줄이 전과 같은지
- [ ] Orca 사이드바의 Claude 사용량 미터가 계속 갱신되는지 (Orca 훅 포워딩 유지)
- [ ] `%LOCALAPPDATA%\AIStatusDeck\claude-usage.json`이 생기는지(B-0을 먼저 해야 함), **P01**: 리셋 시각이 epoch 초인지. 아래 명령은 값을 출력하지 않고 단위·형식만 출력합니다.
  ```powershell
  node -e "const j=JSON.parse(require('fs').readFileSync(process.env.LOCALAPPDATA+'/AIStatusDeck/claude-usage.json','utf8'));for(const k of ['5h','7d']){const w=j.windows&&j.windows[k];console.log(k, w? ('resets_at:'+(Number.isInteger(w.resets_at)&&w.resets_at>1.5e9&&w.resets_at<1e10?'epoch_seconds':'UNEXPECTED')+' captured_at:'+(isNaN(Date.parse(w.captured_at))?'UNEXPECTED':'iso')+' used_pct:'+(typeof w.used_pct==='number'?'number':'UNEXPECTED')) : 'absent')};console.log('keys:',Object.keys(j).sort().join(','))"
  ```
  기대 출력: `5h resets_at:epoch_seconds captured_at:iso used_pct:number`, 7d도 같은 형식, `keys: schema,source,windows,written_at`
- [ ] 파일에 `session_id`, `cwd`, `transcript_path`, 경로가 없는지: `Select-String -Path "$env:LOCALAPPDATA\AIStatusDeck\claude-usage.json" -Pattern 'session|cwd|transcript|:\\\\'` 결과 없음

### 되돌리기 (스크립트: `tools/partb/rollback-claude-mirror.ps1`)

```powershell
& powershell -NoProfile -ExecutionPolicy Bypass -File "$repo\tools\partb\rollback-claude-mirror.ps1" -Stage '<적용 때 출력된 stage 경로>'
# 사용량 파일도 지우려면 -RemoveUsageData
```

- `planned` 및 `rolled_back` 기록은 대상 파일을 변경하지 않습니다. `applying` 또는 `applied`의 백업 해시와 고정 모듈명만 복구에 사용합니다. 백업이 손상됐으면 아무것도 바꾸지 않고 exit 22로 멈춥니다.
- 파일마다 디스크 상태를 manifest와 대조합니다. "설치 후 해시"면 되돌리고, "설치 전 해시"(또는 원래 없던 미러 모듈이 없음)면 그대로 둡니다. 둘 다 아니면 주인님이 고친 것으로 보고 exit 20/21로 멈추며 아무것도 건드리지 않습니다(TC-T03).
- 그래서 부분 적용(미러 모듈만 들어간 상태, 마지막 manifest 기록 실패)도 같은 명령으로 되돌립니다(TC-T10, T11).
- statusline은 백업에서 원자적으로 되돌립니다. 미러 모듈은 원래 있었으면 백업으로 복구하고, 없었으면 staging으로 옮겨 제거합니다. 다시 실행하면 아무 일도 하지 않습니다(`"already":true`).
- 가장 빠른 비상 조치: 미러 모듈 파일만 지우면 패치된 줄은 아무 일도 하지 않습니다.

## B-2. Stream Deck 개발 도구와 의존성 설치

버전은 모두 정확히 고정했고, 고른 시점에 공개된 지 14일이 넘은 것만 썼습니다.

| 패키지 | 버전 | 범위 |
|---|---|---|
| `@elgato/cli` | 1.10.5 | 전역 (승인 필요) |
| `@elgato/streamdeck` | 3.0.5 | `streamdeck/` 로컬 |
| `rollup` / `@rollup/plugin-commonjs` / `-node-resolve` / `-typescript` | 4.68.7 / 29.0.3 / 16.0.3 / 12.3.1 | 로컬 dev |
| `typescript` / `tslib` | 5.9.3 / 2.9.1 | 로컬 dev |

`streamdeck/.npmrc`: `ignore-scripts=true`(의존성 설치 스크립트 실행 안 함), `save-exact=true`, `package-lock=true`.
- `ignore-scripts=true`는 npm의 `pre`/`post` 스크립트(`prebuild` 등)도 건너뜁니다. 그래서 검증 단계는 pre 스크립트에 두지 않았습니다(아래 빌드 관문 참고).

### 설치 전 상태 기록 (CLI 롤백용)
```powershell
$pre = "$env:TEMP\ai-status-deck-preinstall-$(Get-Date -Format yyyyMMdd-HHmmss).txt"
"streamdeck command: " + [bool](Get-Command streamdeck -ErrorAction SilentlyContinue) | Out-File $pre
npm ls -g @elgato/cli --depth=0 2>&1 | Out-File $pre -Append
"node_modules existed: " + (Test-Path "$repo\streamdeck\node_modules") | Out-File $pre -Append
"bin existed: " + (Test-Path "$repo\streamdeck\local.ai-status-deck.sdPlugin\bin") | Out-File $pre -Append
"package-lock existed: " + (Test-Path "$repo\streamdeck\package-lock.json") | Out-File $pre -Append
```

### 설치와 빌드
```powershell
npm install -g @elgato/cli@1.10.5           # 전역 (승인 필요)
streamdeck -v                                # 1.10.5 (CLI 1.10.5는 --version 플래그가 없습니다)
cd $repo\streamdeck
npm install                                  # 첫 설치: package-lock.json 생성 → 검토 후 커밋. 이후에는 npm ci
npm run typecheck                            # tsc --noEmit: SDK 3.x API(@action, isKey, setImage, onSystemDidWakeUp) 확인
```

### sdpi-components v4 로컬 포함 (승인 필요, 1회 다운로드)
- 고정값(`streamdeck/vendor.lock.json`): 태그 v4.0.1, 커밋 `06185f14529f890a35cda283be1ec1b1445c7c58`, 파일 `dist/sdpi-components.js`, 크기 55823 바이트, git blob SHA-1 `4e2f9d2f1e21cbdc05236e333d353c8cac871ef6`
- git blob SHA-1은 내용만으로 계산되므로, 전송 경로를 믿지 않고도 받은 파일이 그 커밋의 파일인지 확인할 수 있습니다.
```powershell
$stage = New-Item -ItemType Directory "$env:TEMP\sdpi-$([guid]::NewGuid().ToString('N'))"
curl.exe -fsSL -o "$stage\sdpi-components.js" "https://raw.githubusercontent.com/GeekyEggo/sdpi-components/06185f14529f890a35cda283be1ec1b1445c7c58/dist/sdpi-components.js"
node "$repo\tools\vendor-sdpi.mjs" --from "$stage\sdpi-components.js" --record   # 크기+blob SHA-1 검증 → ui/로 복사 → SHA-256 기록
Remove-Item $stage -Recurse
```
- `vendor.lock.json`에 기록된 `sha256`을 커밋합니다.
- **빌드 관문 2중:**
  - `npm run build`·`watch` 스크립트 본문이 `node ../tools/vendor-sdpi.mjs --check && rollup …`으로 시작합니다. `ignore-scripts=true`에서도 실행되고(TC-T06b), 파일이 없거나 크기·blob SHA-1·SHA-256이 다르면 rollup 전에 멈춥니다.
  - Rollup 첫 플러그인 `vendorGate()`(`streamdeck/vendor-gate.mjs`)가 `buildStart`에서 같은 검증을 다시 하고, 실패하면 빌드를 중단합니다. `npx rollup -c`처럼 npm을 거치지 않아도 적용됩니다(TC-T07).

```powershell
npm run build                                # vendor 검증 → rollup(vendorGate 재검증) → bin/plugin.js + bin/package.json {"type":"module"}
streamdeck validate local.ai-status-deck.sdPlugin
```
- Rollup 설정: `@elgato/streamdeck`가 쓰는 `ws`는 ESM 래퍼 뒤의 CommonJS이므로 `@rollup/plugin-commonjs`로 번들합니다. node-resolve는 `exportConditions: ['node']`, `preferBuiltins: true`입니다(TC-T07).
- Pass 기준: `tsc` 오류 0, `vendor-sdpi --check` 통과, `streamdeck validate` 통과

### CLI·의존성 되돌리기
- 설치 전 기록에서 `@elgato/cli`가 **없었을 때만** `npm uninstall -g @elgato/cli`를 실행합니다. 있었으면 기록된 버전으로 `npm install -g @elgato/cli@<기록 버전>`을 실행합니다.
- 설치 전 기록에서 **없었던 것만** 지웁니다: `node_modules existed: False`면 `Remove-Item $repo\streamdeck\node_modules -Recurse`, `bin existed: False`면 `local.ai-status-deck.sdPlugin\bin` 삭제, `package-lock existed: False`이고 아직 커밋하지 않았으면 `package-lock.json` 삭제. 원래 있던 것은 그대로 둡니다.

## B-3. 오프라인 Node 24 기동 (TC-P03, 두 경우를 따로 기록)

| 경우 | 조건 | 기록할 것 |
|---|---|---|
| ① 깨끗한 상태 완전 오프라인 첫 실행 | `%APPDATA%\Elgato\StreamDeck\NodeJS` 아래 24.x 런타임이 **없는** 상태에서, **네트워크 자체를 차단**하고 처음 링크·기동. 차단 방법: 모든 네트워크 어댑터 비활성화, 케이블·Wi-Fi 물리 분리, 또는 비행기 모드. 앱별 방화벽 차단은 쓰지 않습니다. Node 자식 프로세스와 PI(웹뷰)의 외부 통신까지 함께 막아야 하기 때문입니다 | 플러그인 기동 여부, Stream Deck 로그의 런타임 다운로드 시도·오류 문구, PI가 열리고 원격 리소스 오류가 없는지 |
| ② 초기 준비 완료 후 오프라인 재시작 | 온라인에서 한 번 기동해 24.x 런타임이 생긴 뒤, ①과 같은 방법으로 네트워크 자체를 차단하고 Stream Deck 앱을 완전히 종료했다가 재실행 | 플러그인 기동 여부, PI 동작 |

1. [ ] 사전 상태 기록: `Test-Path "$env:APPDATA\Elgato\StreamDeck\NodeJS"`, 있으면 `Get-ChildItem` 결과 (현재 없음)
2. [ ] ①: 네트워크 자체 차단(어댑터 비활성화·물리 분리·비행기 모드) → `streamdeck link local.ai-status-deck.sdPlugin` → `streamdeck restart local.ai-status-deck` → 기동 여부와 로그(`%APPDATA%\Elgato\StreamDeck\logs\StreamDeck0.log`, `local.ai-status-deck.sdPlugin\logs\`) 기록
3. [ ] 네트워크 복구 → 다시 기동해 24.x 폴더 생성 확인
4. [ ] ②: 네트워크 자체 차단 → 앱 완전 종료 → 재실행 → 기동 여부 기록
5. 판정
   - ②가 Pass이고 ①이 Fail이면 "첫 설치는 반드시 온라인" 제약을 Phase 1 설치 절차에 넣습니다.
   - ②도 Fail이면 SDKVersion·Nodejs 설정을 다시 검토합니다.

## B-4. Neo 실기기 한글 SVG와 PNG 비교 (TC-P04)

1. [ ] Stream Deck 앱에서 "AI Status Deck → [테스트] 렌더 비교 (Phase 0)" 액션을 Neo 키 하나에 놓습니다. 주인님이 관리하는 `ORCA` 폴더 안의 빈 키를 권장합니다. 액션 목록에서 체크무늬 아이콘으로 구분됩니다.
2. [ ] 키를 6번 누르면서 `project-attention` SVG·PNG, `usage-claude-5h` SVG·PNG, `usage-reset` SVG·PNG 순서로 확인합니다. Claude 5h 샘플의 잔여량 63%는 두 이미지 모두 녹색(51% 이상)입니다. 20~50%는 노란색, 19% 이하는 빨간색입니다.
3. [ ] 항목마다 다음을 기록합니다: 한글 글리프가 □로 나오지 않는지, 잘림·겹침이 없는지, 1 m 거리 가독성, 색 대비
4. 판정: SVG가 모든 항목을 통과하면 **SVG를 유지**합니다. 하나라도 실패하면 PNG 경로(GDI+ 렌더)로 바꿉니다. 샘플은 `streamdeck/samples/`에 있고 PNG는 `tools/gen-png-samples.ps1`로 다시 만들 수 있습니다.
5. [ ] 확인이 끝나면 테스트 액션을 키에서 지웁니다(실사용 키에 두지 않음).
6. 결과: Neo 실기기에서 한글 SVG 깨짐이 없어 **SVG 유지**로 확정했습니다. Phase 1에서 테스트 액션(매니페스트·코드·이미지)은 제거했습니다.

## B-5. Stream Deck 되돌리기

```powershell
streamdeck unlink local.ai-status-deck     # 또는 %APPDATA%\Elgato\StreamDeck\Plugins\local.ai-status-deck.sdPlugin 링크 삭제
```
- B-2의 "CLI·의존성 되돌리기"를 따릅니다(설치 전 기록 기준).
- 키에 놓은 액션은 Stream Deck 앱에서 지웁니다.

## 주인님 승인이 필요한 항목

1. `%LOCALAPPDATA%\AIStatusDeck` 생성(또는 기존 폴더 보존)과 DACL 강화, 설치 기록 저장 (B-0)
2. `%USERPROFILE%\.claude\statusline-command.js` 교체와 미러 모듈 설치 (B-1, 스크립트 dry run 확인 후 `-Apply`)
3. `@elgato/cli@1.10.5` 전역 설치, `streamdeck/` 폴더 npm 의존성 설치 (B-2)
4. sdpi-components v4.0.1 파일 1회 다운로드 (B-2, 커밋 고정 URL + blob 해시 검증)
5. Stream Deck 플러그인 링크와 앱 재시작, 오프라인 ①·② 테스트 (B-3)
6. Neo 실기기 키 배치와 육안 확인 (B-4)
7. (Phase 1) 브리지를 Orca에 설치 또는 개발 로드: 권한 `workspace:read`, `agent:read`. 승인 지문은 파일 내용에 따라 바뀝니다.
