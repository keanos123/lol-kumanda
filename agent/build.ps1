# LolKumanda.exe derleme
# Kullanım:  .\build.ps1 -Relay https://lol-kumanda.<hesap>.workers.dev
param([Parameter(Mandatory = $true)][string]$Relay)
Set-Location $PSScriptRoot
"RELAY_URL = '$($Relay.TrimEnd('/'))'" | Set-Content -Encoding utf8 relay_url.py
python -m PyInstaller --onefile --console --clean --noconfirm `
  --name LolKumanda --icon "$PSScriptRoot\assets\kumanda.ico" `
  --distpath dist --workpath build --specpath build `
  --exclude-module PIL --exclude-module numpy --exclude-module tkinter `
  --exclude-module setuptools --exclude-module pkg_resources --exclude-module pydoc `
  --exclude-module unittest --exclude-module email.test --exclude-module lib2to3 `
  --exclude-module cryptography --exclude-module OpenSSL --exclude-module lxml `
  --exclude-module backports --exclude-module zstandard --exclude-module brotli `
  --exclude-module socks --exclude-module xmlrpc --exclude-module tracemalloc `
  --exclude-module chardet `
  kumanda.py 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "Derleme başarısız"; exit 1 }
Write-Host "Hazır: $PSScriptRoot\dist\LolKumanda.exe"
