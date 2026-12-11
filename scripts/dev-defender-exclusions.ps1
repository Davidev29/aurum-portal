<#
.SYNOPSIS
    Adiciona exclusões do Microsoft Defender para o checkout e os artefatos de dev.

.DESCRIPTION
    Script OPT-IN e INTERATIVO. Não é chamado por `npm run dev`, por hooks,
    por CI nem por qualquer outro automação do repositório: execute-o apenas
    quando você (administrador da máquina) confirmar que o Defender está
    causando lentidão de I/O no checkout.

    Exclui, por padrão:
      - a raiz do projeto (pasta que contém `scripts/`)
      - <projeto>\node_modules
      - <projeto>\.next
      - <projeto>\dist-electron
      - a raiz fiscal, somente se -FilesRoot for passado explicitamente

    Exclusões de Diretório no Defender reduzem a proteção em tempo real sobre
    todo o conteúdo dessas pastas. Isso NÃO é necessário para o app funcionar.
    Para reverter, use Remove-MpPreference -ExclusionPath <caminho>.

.PARAMETER FilesRoot
    Caminho opcional da raiz fiscal (pasta com os documentos do escritório).
    Só é incluído quando este parâmetro é informado.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-defender-exclusions.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-defender-exclusions.ps1 -FilesRoot 'D:\Fiscal'

.EXAMPLE
    # Simular sem alterar nada:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-defender-exclusions.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter()]
    [string] $FilesRoot
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Write-Warning @'
AVISO DE SEGURANÇA — exclusões do Microsoft Defender (OPT-IN)
  Este script reduz a proteção em tempo real sobre as pastas excluídas.
  Rode-o somente se você confirmou que o Defender está travando o I/O do dev.
  Ele NÃO é executado automaticamente por npm run dev, hooks ou CI.
  Para desfazer: Remove-MpPreference -ExclusionPath '<caminho>'.
'@

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error 'É necessário executar como Administrador (Execute como administrador). Nada foi alterado.' -ErrorAction Continue
    exit 1
}

try {
    $mp = Get-MpPreference -ErrorAction Stop
} catch {
    Write-Error "Não foi possível consultar o Microsoft Defender: $($_.Exception.Message). Nada foi alterado." -ErrorAction Continue
    exit 1
}

$projectRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$paths = @(
    $projectRoot,
    (Join-Path $projectRoot 'node_modules'),
    (Join-Path $projectRoot '.next'),
    (Join-Path $projectRoot 'dist-electron')
)

if ($PSBoundParameters.ContainsKey('FilesRoot') -and -not [string]::IsNullOrWhiteSpace($FilesRoot)) {
    if (-not (Test-Path -LiteralPath $FilesRoot -PathType Container)) {
        Write-Error "FilesRoot não é um diretório existente: $FilesRoot. Nada foi alterado." -ErrorAction Continue
        exit 1
    }
    $resolvedFilesRoot = (Resolve-Path -LiteralPath $FilesRoot).Path
    # Nunca excluir a raiz de um volume inteiro.
    if ($resolvedFilesRoot -match '^[A-Za-z]:\\?$') {
        Write-Error "FilesRoot aponta para a raiz de um volume ($resolvedFilesRoot). Nada foi alterado." -ErrorAction Continue
        exit 1
    }
    $paths += $resolvedFilesRoot
}

$current = @($mp.ExclusionPath | Where-Object { $_ })
$changed = 0
foreach ($p in $paths) {
    if ($current -contains $p) {
        Write-Host "Já excluído (inalterado): $p"
        continue
    }
    if ($PSCmdlet.ShouldProcess($p, 'Add-MpPreference -ExclusionPath')) {
        Add-MpPreference -ExclusionPath $p -ErrorAction Stop
        $changed++
        Write-Host "Exclusão adicionada: $p"
    }
}

Write-Host ''
Write-Host "Concluído: $changed exclusão(ões) adicionada(s); $($paths.Count) caminho(s) verificados."
Write-Host 'Para reverter: Remove-MpPreference -ExclusionPath "<caminho>"'
