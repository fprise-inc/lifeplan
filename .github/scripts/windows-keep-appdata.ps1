# 0267: Windows のインストーラー（NSIS・MSI）で入れて、入れ直して、消しても、アプリのデータのフォルダが残ることを試す。
# 使い方（リポジトリの直下で）: pwsh .github/scripts/windows-keep-appdata.ps1
# app-bundle のワークフローの Windows のジョブで、ビルドの後に流す。
#
# 先に %APPDATA%\<識別子>\data\ と %LOCALAPPDATA%\<識別子>\ に目印のファイルを置き、次の順に流して、毎回目印が残っていることを見る:
#   1. NSIS で入れる（/S）
#   2. NSIS の削除の手順を、何も出さずに流す（/S）
#   3. MSI で入れて（/qn）消す（/x /qn）
#   4. NSIS でもう一度入れる（/P）
#   5. 同じ版の NSIS をもう一度流す（/P。前の版の削除の手順を流してから入れる「削除してから入れる」の道）
#   6. NSIS の削除の手順を、進み具合だけを出して流す（/P）
# 削除の手順の確認画面の印は、画面を押せないのでここでは試せない（印を出さないことは app/test/windows-installer-keeps-data.test.ts が
# ひな形の中身で見る）。
$ErrorActionPreference = 'Stop'

$conf = Get-Content -Raw -Encoding utf8 app/src-tauri/tauri.conf.json | ConvertFrom-Json
$id = $conf.identifier
$product = $conf.productName
$bundles = Get-ChildItem -Path app/src-tauri/target -Recurse -File | Where-Object { $_.DirectoryName -match '\\release\\bundle\\(nsis|msi)$' }
$setup = $bundles | Where-Object { $_.Name -like '*-setup.exe' } | Select-Object -First 1
$msi = $bundles | Where-Object { $_.Extension -eq '.msi' } | Select-Object -First 1
if (-not $setup) { throw 'NSIS のインストーラーが見つかりません' }
if (-not $msi) { throw 'MSI が見つかりません' }
Write-Host "NSIS: $($setup.FullName)"
Write-Host "MSI: $($msi.FullName)"

$markers = @(
  (Join-Path $env:APPDATA "$id\data\households\keep.txt"),
  (Join-Path $env:APPDATA "$id\data\backups\keep.txt"),
  (Join-Path $env:APPDATA "$id\data\keys\keep.txt"),
  (Join-Path $env:LOCALAPPDATA "$id\keep.txt")
)
foreach ($m in $markers) {
  New-Item -ItemType Directory -Force -Path (Split-Path $m) | Out-Null
  Set-Content -Path $m -Value 'keep'
}

function Assert-Kept([string]$when) {
  foreach ($m in $markers) {
    if (-not (Test-Path $m)) { throw "$when の後に $m が消えた" }
  }
  Write-Host "残っている: $when"
}

function Invoke-Waited([string]$file, [string[]]$arguments, [int[]]$ok = @(0)) {
  Write-Host "> $file $($arguments -join ' ')"
  $p = Start-Process -FilePath $file -ArgumentList $arguments -PassThru
  # 画面の出る道（/P）が何かを待って止まったときに、ジョブの時間切れまで待たない
  if (-not $p.WaitForExit(180000)) {
    Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { Write-Host "開いている画面: $($_.ProcessName) 「$($_.MainWindowTitle)」" }
    & taskkill.exe /T /F /PID $p.Id | Out-Null
    throw "$file $($arguments -join ' ') が3分で終わらなかった"
  }
  if ($ok -notcontains $p.ExitCode) { throw "$file が終了コード $($p.ExitCode) で終わった" }
}

# NSIS の入れた場所（ユーザー単位の削除の手順の登録から読む）
$uninstKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"
function Get-InstallDir {
  if (-not (Test-Path $uninstKey)) { throw "削除の手順の登録（$uninstKey）が無い" }
  return (Get-ItemProperty $uninstKey).InstallLocation.Trim('"')
}
function Assert-Installed([string]$when) {
  $dir = Get-InstallDir
  if (-not (Test-Path (Join-Path $dir "$($conf.mainBinaryName).exe"))) { throw "$when の後に $dir にアプリが無い" }
  return $dir
}
# 削除の手順は _?= を付けてその場で流す（付けないと一時フォルダに写して流し、すぐ戻ってくる）
function Invoke-Uninstaller([string]$dir, [string]$mode) {
  Invoke-Waited (Join-Path $dir 'uninstall.exe') @($mode, "_?=$dir")
  if (Test-Path (Join-Path $dir "$($conf.mainBinaryName).exe")) { throw "削除の手順（$mode）の後もアプリが残っている" }
}

Invoke-Waited $setup.FullName @('/S')
$dir = Assert-Installed 'NSIS で入れる（/S）'
Assert-Kept 'NSIS で入れる（/S）'

Invoke-Uninstaller $dir '/S'
Assert-Kept 'NSIS の削除の手順（/S）'

# MSI はマシン単位（Program Files）に入る。3010 は「再起動が要る」で、成功のうち
Invoke-Waited 'msiexec.exe' @('/i', "`"$($msi.FullName)`"", '/qn', '/norestart') @(0, 3010)
Assert-Kept 'MSI で入れる'
Invoke-Waited 'msiexec.exe' @('/x', "`"$($msi.FullName)`"", '/qn', '/norestart') @(0, 3010)
Assert-Kept 'MSI を消す'

# 画面の出る削除の手順は、入れたときに覚えた言語（HKCU の発行元\製品名 の Installer Language）が無いと言語を選ぶ画面を出して待つ。
# 何も出さずに入れた（/S）ときは覚えないので、ここからは進み具合だけを出して入れる（/P。画面から入れたときと同じく言語を覚える）
Invoke-Waited $setup.FullName @('/P')
$dir = Assert-Installed 'NSIS でもう一度入れる（/P）'
$lang = Get-ItemProperty -Path "HKCU:\Software\$($conf.bundle.publisher)\$product" -Name 'Installer Language' -ErrorAction SilentlyContinue
Write-Host "覚えた言語: $($lang.'Installer Language')"

Invoke-Waited $setup.FullName @('/P')
$dir = Assert-Installed '同じ版を入れ直す（/P）'
Assert-Kept '同じ版を入れ直す（/P）'

Invoke-Uninstaller $dir '/P'
Assert-Kept 'NSIS の削除の手順（/P）'

Write-Host 'どの道でも、アプリのデータのフォルダは残った'
