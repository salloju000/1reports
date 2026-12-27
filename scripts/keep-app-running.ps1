<#
Lets the app run at night, so scheduled reports are made while nobody is using it. IIS stops an app 20 minutes after
the last request unless told otherwise; a report that was due then is made only when someone opens the site.
Run on the server in an Administrator PowerShell. On its own it only shows the settings and changes nothing:
  & '\\tsclient\D\SSSSS\1R\scripts\keep-app-running.ps1'
To change them (changing a pool may restart it, so do it when nobody is running a report):
  & '\\tsclient\D\SSSSS\1R\scripts\keep-app-running.ps1' -Apply
It prints the values it replaces, so they can be put back.
#>
[CmdletBinding()]
param(
    [switch]$Apply,
    [string]$Site = 'C:\publish\1Reports',
    [string]$Pool = '1Reports'
)

$ErrorActionPreference = 'Stop'
Add-Type -Path "$env:windir\System32\inetsrv\Microsoft.Web.Administration.dll"
$iis = New-Object Microsoft.Web.Administration.ServerManager
$appPool = $iis.ApplicationPools[$Pool]
if (!$appPool) { throw "There is no application pool $Pool. Nothing was changed." }

# The site or application whose files are the app's, whatever it is called in IIS.
$found = @(foreach ($webSite in $iis.Sites) { foreach ($app in $webSite.Applications) {
    $files = $app.VirtualDirectories['/']
    if ($app.ApplicationPoolName -eq $Pool -and $files -and
        [Environment]::ExpandEnvironmentVariables($files.PhysicalPath).TrimEnd('\') -eq $Site.TrimEnd('\')) {
        [pscustomobject]@{ Name = "$($webSite.Name)$($app.Path)"; App = $app }
    }
} })
if ($found.Count -ne 1) {
    foreach ($webSite in $iis.Sites) { foreach ($app in $webSite.Applications) {
        Write-Host "  $($webSite.Name)$($app.Path)  pool $($app.ApplicationPoolName)  files $($app.VirtualDirectories['/'].PhysicalPath)"
    } }
    throw "Found $($found.Count) applications in pool $Pool with files in $Site; expected 1. Nothing was changed."
}
$app = $found[0].App

function Show-Setting([string]$When) {
    Write-Host $When
    Write-Host "  Stop after being idle for : $($appPool.ProcessModel.IdleTimeout)   (00:00:00 = never)"
    Write-Host "  Start with Windows        : $(if ([int]$appPool.GetAttributeValue('startMode') -eq 1) { 'yes' } else { 'no' })"
    Write-Host "  Start the app by itself   : $(if ($app.GetAttributeValue('preloadEnabled')) { 'yes' } else { 'no' })"
}

# "Start the app by itself" needs this part of IIS; without it the pool starts, but the app waits for a visitor.
$modules = $iis.GetApplicationHostConfiguration().GetSection('system.webServer/globalModules').GetCollection()
$warmUp = @($modules | Where-Object { $_['name'] -eq 'ApplicationInitializationModule' }).Count -gt 0
Write-Host "Application $($found[0].Name) in pool $Pool."
Write-Host "Application Initialization is $(if ($warmUp) { 'installed' } else { 'NOT installed' })."
Show-Setting 'Now:'
if (!$Apply) { Write-Host 'Nothing was changed. Add -Apply to keep the app running.'; return }

$appPool.ProcessModel.IdleTimeout = [TimeSpan]::Zero
$appPool.SetAttributeValue('startMode', 1)
if ($warmUp) { $app.SetAttributeValue('preloadEnabled', $true) }
else { Write-Warning 'Without Application Initialization, the first visitor after a restart of the server or the pool starts the app.' }
$iis.CommitChanges()
Show-Setting 'Changed to:'
