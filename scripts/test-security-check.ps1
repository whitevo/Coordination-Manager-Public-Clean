$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'security-check.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) {
  throw ($parseErrors | Out-String)
}

$gitleaksArgs = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
    $node.Left -is [System.Management.Automation.Language.VariableExpressionAst] -and
    $node.Left.VariablePath.UserPath -eq 'gitleaksArgs'
}, $true)
if (-not $gitleaksArgs -or $gitleaksArgs.Extent.Text -notmatch "'--redact'") {
  throw 'The security gate must redact gitleaks output.'
}
Write-Host '[PASS] Gitleaks output is configured for redaction'

foreach ($name in @('Get-NodeJsonPackageInventory', 'Get-OsvSeverity', 'Invoke-OsvHighCriticalAudit')) {
  $definition = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  if (-not $definition) {
    throw "Missing function: $name"
  }
  Invoke-Expression $definition.Extent.Text
}

function pnpm {
  $global:LASTEXITCODE = 0
  return '[{"name":"test-project","version":"1.0.0","dependencies":{"alpha":{"version":"1.0.0"},"beta":{"version":"2.0.0"}}}]'
}

$inventory = @(Get-NodeJsonPackageInventory)
if ($inventory.Count -ne 3 -or @($inventory | Where-Object { $_.name -eq 'beta' }).Count -ne 1) {
  throw 'Package inventory must return each package separately, including on Windows PowerShell.'
}
Write-Host '[PASS] Multiple inventory packages are returned separately'
Remove-Item Function:\pnpm

$osvBatchSize = 200
$osvQueryBatchUrl = 'https://example.invalid/querybatch'
$osvVulnUrlBase = 'https://example.invalid/vulns/'

function Get-NodeJsonPackageInventory {
  return $script:testInventory
}

function Invoke-RestMethod {
  param($Method, $Uri, $ContentType, $Body)
  if ($Method -eq 'Post') {
    return $script:batchResponse
  }
  return $script:advisory
}

function Assert-AuditResult {
  param([string]$Name, [bool]$ShouldFail, [string]$ExpectedError)
  $errorMessage = $null
  try {
    Invoke-OsvHighCriticalAudit
  }
  catch {
    $errorMessage = $_.Exception.Message
  }
  if ($ShouldFail -and (-not $errorMessage -or $errorMessage -notlike "*$ExpectedError*")) {
    throw "$Name failed: expected an error containing '$ExpectedError', got '$errorMessage'"
  }
  if (-not $ShouldFail -and $errorMessage) {
    throw "$Name failed unexpectedly: $errorMessage"
  }
  Write-Host "[PASS] $Name"
}

$testInventory = @([pscustomobject]@{ name = 'test-package'; version = '1.0.0' })
$batchResponse = [pscustomobject]@{ results = @([pscustomobject]@{}) }
Assert-AuditResult 'No advisory passes' $false ''

$testInventory = @([pscustomobject]@{ name = 'test-package' })
Assert-AuditResult 'Invalid inventory entry fails' $true 'without a name or version'
$testInventory = @([pscustomobject]@{ name = 'test-package'; version = '1.0.0' })

$batchResponse = [pscustomobject]@{
  results = @([pscustomobject]@{ vulns = @([pscustomobject]@{ id = 'TEST-1' }) })
}
$advisory = [pscustomobject]@{ database_specific = [pscustomobject]@{ severity = 'LOW' } }
Assert-AuditResult 'Low severity passes' $false ''

$advisory = [pscustomobject]@{ database_specific = [pscustomobject]@{ severity = 'HIGH' } }
Assert-AuditResult 'High severity fails' $true 'high/critical'

$advisory = [pscustomobject]@{
  severity = @([pscustomobject]@{ score = '2.0' }, [pscustomobject]@{ score = '9.8' })
}
Assert-AuditResult 'Highest numeric severity fails' $true 'high/critical'

$advisory = [pscustomobject]@{
  severity = @([pscustomobject]@{ score = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' })
}
Assert-AuditResult 'Unclassified CVSS severity fails' $true 'unclassified'

$advisory = [pscustomobject]@{
  severity = @(
    [pscustomobject]@{ score = '2.0' },
    [pscustomobject]@{ score = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }
  )
}
Assert-AuditResult 'Low numeric score does not hide an unclassified score' $true 'unclassified'

$batchResponse = [pscustomobject]@{ results = @() }
Assert-AuditResult 'Incomplete batch fails' $true 'incomplete batch response'

$batchResponse = [pscustomobject]@{ results = @($null) }
Assert-AuditResult 'Null batch result fails' $true 'empty result'
