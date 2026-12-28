<#
.SYNOPSIS
  Sample CPU and memory usage for FoliaMD and its descendant WebView2 process tree.

.DESCRIPTION
  Collects normalized CPU%, total WorkingSet (MB), total PrivateMemory (MB),
  host-only memory (MB), and child process count at a fixed interval.
  Writes JSONL samples and prints a summary (peak, avg, steadyState).

.EXAMPLE
  pwsh -File scripts/perf/sample-process-tree.ps1 -ProcessName FoliaMD -DurationSec 30 -IntervalMs 1000
  pwsh -File scripts/perf/sample-process-tree.ps1 -TargetPid 12345 -DurationSec 7200 -IntervalMs 15000 -OutFile perf-results/soak.jsonl
#>
param(
  [string]$ProcessName = "FoliaMD",
  [int]$TargetPid = 0,
  [int]$IntervalMs = 1000,
  [int]$DurationSec = 10,
  [string]$OutFile = ""
)

$ErrorActionPreference = "SilentlyContinue"
$cpuCount = [Environment]::ProcessorCount
if ($cpuCount -lt 1) { $cpuCount = 1 }

function Get-TreePids([int]$rootPid) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $map = @{}
  foreach ($p in $all) {
    $ppid = [int]$p.ParentProcessId
    if (-not $map.ContainsKey($ppid)) {
      $map[$ppid] = New-Object System.Collections.Generic.List[int]
    }
    $map[$ppid].Add([int]$p.ProcessId)
  }
  $result = New-Object System.Collections.Generic.HashSet[int]
  $stack = New-Object System.Collections.Generic.Stack[int]
  [void]$result.Add($rootPid)
  $stack.Push($rootPid)
  while ($stack.Count -gt 0) {
    $cur = $stack.Pop()
    if ($map.ContainsKey($cur)) {
      foreach ($kid in $map[$cur]) {
        if ($result.Add($kid)) {
          $stack.Push($kid)
        }
      }
    }
  }
  return $result
}

function Resolve-RootPid {
  if ($TargetPid -gt 0) {
    $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if ($proc) { return $TargetPid }
  }
  $found = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { return [int]$found.Id }
  return 0
}

$rootPid = Resolve-RootPid
if ($rootPid -eq 0) {
  Write-Error "Process not found (ProcessName=$ProcessName, TargetPid=$TargetPid)"
  exit 1
}

if ($OutFile) {
  $parentDir = Split-Path -Parent $OutFile
  if ($parentDir -and -not (Test-Path $parentDir)) {
    New-Item -ItemType Directory -Force -Path $parentDir | Out-Null
  }
  if (Test-Path $OutFile) { Remove-Item $OutFile -Force }
}

$prevCpu = @{}
$prevTime = Get-Date
$deadline = $prevTime.AddSeconds($DurationSec)
$samples = New-Object System.Collections.Generic.List[object]

while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds $IntervalMs
  $now = Get-Date
  $elapsedSec = [Math]::Max(0.05, ($now - $prevTime).TotalSeconds)

  $treePids = Get-TreePids -rootPid $rootPid
  if ($treePids.Count -eq 0) { break }

  $totalWs = 0.0
  $totalPriv = 0.0
  $hostWs = 0.0
  $hostPriv = 0.0
  $totalCpuDelta = 0.0
  $aliveCount = 0
  $nextCpu = @{}

  foreach ($id in $treePids) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $proc) { continue }
    $aliveCount++
    $ws = [double]$proc.WorkingSet64
    $priv = [double]$proc.PrivateMemorySize64
    $totalWs += $ws
    $totalPriv += $priv
    if ($id -eq $rootPid) {
      $hostWs = $ws
      $hostPriv = $priv
    }
    try {
      $cpuSec = [double]$proc.CPU
      $nextCpu[$id] = $cpuSec
      if ($prevCpu.ContainsKey($id)) {
        $d = $cpuSec - $prevCpu[$id]
        if ($d -gt 0) { $totalCpuDelta += $d }
      }
    } catch {}
  }

  $cpuPct = [Math]::Round(($totalCpuDelta / ($elapsedSec * $cpuCount)) * 100.0, 2)
  $wsMb = [Math]::Round($totalWs / 1MB, 2)
  $privMb = [Math]::Round($totalPriv / 1MB, 2)
  $hostWsMb = [Math]::Round($hostWs / 1MB, 2)
  $hostPrivMb = [Math]::Round($hostPriv / 1MB, 2)

  $sample = [PSCustomObject]@{
    ts          = $now.ToString("o")
    rootPid     = $rootPid
    procCount   = $aliveCount
    cpuPct      = $cpuPct
    workingSetMB = $wsMb
    privateMB   = $privMb
    hostWsMB    = $hostWsMb
    hostPrivMB  = $hostPrivMb
  }
  $samples.Add($sample)
  if ($OutFile) {
    $line = ($sample | ConvertTo-Json -Compress) + "`n"
    [System.IO.File]::AppendAllText($OutFile, $line, (New-Object System.Text.UTF8Encoding($false)))
  }

  $prevCpu = $nextCpu
  $prevTime = $now
  if ($aliveCount -eq 0) { break }
}

if ($samples.Count -eq 0) {
  Write-Error "No samples collected."
  exit 1
}

# Skip the very first sample for CPU average because delta starts from zero
$cpuSamples = if ($samples.Count -gt 1) { $samples | Select-Object -Skip 1 } else { $samples }
$tailCount = [Math]::Max(1, [int][Math]::Ceiling($samples.Count * 0.25))
$tail = $samples | Select-Object -Last $tailCount

$summary = [PSCustomObject]@{
  samples            = $samples.Count
  cpuAvgPct          = [Math]::Round(($cpuSamples | Measure-Object -Property cpuPct -Average).Average, 2)
  cpuPeakPct         = [Math]::Round(($cpuSamples | Measure-Object -Property cpuPct -Maximum).Maximum, 2)
  workingSetPeakMB   = [Math]::Round(($samples | Measure-Object -Property workingSetMB -Maximum).Maximum, 2)
  workingSetSteadyMB = [Math]::Round(($tail | Measure-Object -Property workingSetMB -Average).Average, 2)
  privatePeakMB      = [Math]::Round(($samples | Measure-Object -Property privateMB -Maximum).Maximum, 2)
  privateSteadyMB    = [Math]::Round(($tail | Measure-Object -Property privateMB -Average).Average, 2)
  outFile            = $OutFile
}

$summary | ConvertTo-Json -Depth 4
