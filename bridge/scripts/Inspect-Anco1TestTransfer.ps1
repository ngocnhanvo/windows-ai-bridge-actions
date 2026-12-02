# Retired in Bridge v0.7.9. The project owner confirmed the local Anco1
# installation is test-only. SQL inspection belongs to the Anco1 Actions
# workflow using its configured secrets, not the Windows Bridge.
param([Parameter(Mandatory=$true)][string]$DocumentNumber)
@{status='unavailable';code='RETIRED_USE_ANCO1_ACTIONS'} | ConvertTo-Json -Compress
