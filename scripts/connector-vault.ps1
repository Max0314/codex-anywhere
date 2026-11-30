param([ValidateSet('get','put','clear')]$Action, [ValidateSet('claude','device')]$Name)
$ErrorActionPreference = 'Stop'
$vault = [Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]::new()
$resource = 'Fribench.Connector'
$credential = $null
try { $credential = $vault.Retrieve($resource,$Name) } catch {
  if ($_.Exception.HResult -ne -2147023728 -and $_.Exception.InnerException.HResult -ne -2147023728) { throw }
}
if ($Action -eq 'get' -and $credential) {
  $credential.RetrievePassword()
  [Console]::Write($credential.Password)
} elseif ($Action -eq 'put') {
  $value = [Console]::In.ReadToEnd().Trim()
  if (!$value) { throw 'Empty credential' }
  $entry = [Windows.Security.Credentials.PasswordCredential,Windows.Security.Credentials,ContentType=WindowsRuntime]::new($resource,$Name,$value)
  $vault.Add($entry)
} elseif ($Action -eq 'clear' -and $credential) {
  $vault.Remove($credential)
}
