param([Parameter(Mandatory = $true)][string]$Directory)
$ErrorActionPreference = 'Stop'
$thumbprint = $env:DESKTOP_WINDOWS_SIGNING_THUMBPRINT
if ($thumbprint -notmatch '^[a-fA-F0-9]{40}$') { throw 'Missing expected Windows signing thumbprint' }
foreach ($pattern in @('*.msi', '*-setup.exe')) {
  $files = @(Get-ChildItem -LiteralPath $Directory -Filter $pattern -File)
  if ($files.Count -ne 1) { throw "Expected one $pattern installer" }
  $sig = Get-AuthenticodeSignature -LiteralPath $files[0].FullName
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne $thumbprint -or !$sig.TimeStamperCertificate) {
    throw "Invalid, untrusted, or untimestamped Authenticode signature: $($files[0].Name)"
  }
}
