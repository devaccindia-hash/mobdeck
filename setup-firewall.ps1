# Allows phones on your home Wi-Fi to reach MobDeck. Run once as Administrator:
#   Right-click PowerShell > Run as administrator, then:
#   powershell -ExecutionPolicy Bypass -File .\setup-firewall.ps1
#Requires -RunAsAdministrator
param([int]$Port = 8765)

$name = "MobDeck (TCP $Port)"
Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $Port `
    -Action Allow -Profile Private | Out-Null
Write-Host "Firewall rule added: $name (Private networks only)" -ForegroundColor Green

# Block rules beat allow rules. Clicking "Cancel" on the Windows prompt the first time Node ran creates one.
$blocks = Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue |
    Where-Object { $_.Program -like '*node.exe' } | Get-NetFirewallRule |
    Where-Object { $_.Action -eq 'Block' -and $_.Enabled -eq 'True' }
foreach ($b in $blocks) {
    Write-Warning "Found a firewall rule BLOCKING node.exe: '$($b.DisplayName)'. Remove it with:"
    Write-Host "  Remove-NetFirewallRule -Name '$($b.Name)'"
}

foreach ($p in Get-NetConnectionProfile) {
    if ($p.NetworkCategory -eq 'Public') {
        Write-Warning "Network '$($p.Name)' ($($p.InterfaceAlias)) is set to Public, so the rule won't apply there."
        Write-Host "  If this is your home network, make it Private:"
        Write-Host "  Set-NetConnectionProfile -InterfaceAlias '$($p.InterfaceAlias)' -NetworkCategory Private"
    }
}
