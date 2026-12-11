param(
  [Parameter(Mandatory = $true)]
  [string]$SourceDir,
  [Parameter(Mandatory = $true)]
  [string]$OutputDir,
  [Parameter(Mandatory = $true)]
  [string]$ConfigPath,
  [ValidateSet('Any', 'WPS', 'Microsoft')]
  [string]$RequireProvider = 'Any',
  [switch]$RequireCoreApplications,
  [string]$ReportPath = ''
)

$ErrorActionPreference = 'Stop'
$env:PYTHONIOENCODING = 'utf-8'
$sourceRoot = [IO.Path]::GetFullPath($SourceDir)
$outputRoot = [IO.Path]::GetFullPath($OutputDir)
$renderRoot = Join-Path $outputRoot 'renders'
$jsonPath = if ($ReportPath) {
  [IO.Path]::GetFullPath($ReportPath)
} else {
  Join-Path (Split-Path $outputRoot -Parent) 'office-render-acceptance.json'
}
$officeProcessNames = @('WINWORD', 'EXCEL', 'POWERPNT', 'wps', 'et', 'wpp')
$beforeProcesses = @{}

foreach ($name in $officeProcessNames) {
  Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object {
    $beforeProcesses[$_.Id] = $true
  }
}

function Resolve-Tool {
  param(
    [string]$Configured,
    [string[]]$Candidates,
    [string]$Name
  )
  if ($Configured -and (Test-Path -LiteralPath $Configured)) {
    return [IO.Path]::GetFullPath($Configured)
  }
  foreach ($candidate in $Candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      return [IO.Path]::GetFullPath($candidate)
    }
  }
  $command = Get-Command $Name -ErrorAction SilentlyContinue
  if ($command) {
    return $command.Source
  }
  throw "Required tool not found: $Name"
}

$pdfinfo = Resolve-Tool $env:NW_PDFINFO @(
  'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdfinfo.exe'
) 'pdfinfo'
$pdftoppm = Resolve-Tool $env:NW_PDFTOPPM @(
  'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdftoppm.exe'
) 'pdftoppm'
$python = Resolve-Tool $env:NW_PDF_PYTHON @(
  'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
) 'python'
$pdfInspector = Join-Path $PSScriptRoot 'office-pdf-inspect.py'

New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null
New-Item -ItemType Directory -Path $renderRoot -Force | Out-Null

$configRaw = [IO.File]::ReadAllText(
  [IO.Path]::GetFullPath($ConfigPath),
  [Text.UTF8Encoding]::new($false)
)
$cases = @(($configRaw | ConvertFrom-Json).cases)
if ($cases.Count -eq 0) {
  throw "Office acceptance config has no cases: $ConfigPath"
}

function Release-ComObject {
  param([object]$Value)
  if ($null -eq $Value) { return }
  try {
    [Runtime.InteropServices.Marshal]::FinalReleaseComObject($Value) | Out-Null
  } catch {
  }
}

function Get-ApplicationInfo {
  param([object]$Application)
  $path = ''
  $build = ''
  try { $path = [string]$Application.Path } catch {}
  try { $build = [string]$Application.Build } catch {}
  $path = $path.Trim().Trim('"')
  if ($path -and (Test-Path -LiteralPath $path)) {
    try { $path = (Get-Item -LiteralPath $path -ErrorAction Stop).FullName } catch {}
  }
  $normalizedPath = $path.Replace('/', '\')
  $executableName = if ($normalizedPath) {
    [IO.Path]::GetFileName($normalizedPath)
  } else {
    ''
  }
  $isWps = $normalizedPath -match '\\WPS Software\\WPS Office\\' -or
    $normalizedPath -match '\\Kingsoft\\WPS Office\\'
  $isMicrosoftOffice = $executableName -match '^(WINWORD|EXCEL|POWERPNT)\.EXE$' -and (
    $normalizedPath -match '\\Microsoft Office\\(root\\)?Office\d+\\' -or
    $normalizedPath -match '\\WindowsApps\\Microsoft\.Office\.(Desktop|Win32)_[^\\]+\\Office\d+\\'
  )
  $providerId = if ($isWps) {
    'wps'
  } elseif ($isMicrosoftOffice) {
    'microsoft'
  } else {
    'unknown'
  }
  $provider = switch ($providerId) {
    'wps' { 'WPS Office COM compatibility layer' }
    'microsoft' { 'Microsoft Office' }
    default { 'Unknown Office provider' }
  }
  return [ordered]@{
    name = [string]$Application.Name
    version = [string]$Application.Version
    build = $build
    path = $path
    providerId = $providerId
    provider = $provider
  }
}

function Invoke-WordExport {
  param([string]$Source, [string]$Pdf)
  $app = $null
  $document = $null
  try {
    $app = New-Object -ComObject Word.Application
    $app.Visible = $false
    $app.DisplayAlerts = 0
    $document = $app.Documents.Open($Source, $false, $true, $false)
    $arguments = @(
      $Pdf, 17, $false, 0, 0, 0, 0, 0, $true, $true, 0, $true, $true, $false,
      [Type]::Missing
    )
    $document.GetType().InvokeMember(
      'ExportAsFixedFormat',
      [Reflection.BindingFlags]::InvokeMethod,
      $null,
      $document,
      $arguments
    )
    $loadedText = [string]$document.Content.Text
    return [ordered]@{
      application = Get-ApplicationInfo $app
      loadedText = $loadedText
    }
  } finally {
    if ($document) { try { $document.Close($false) } catch {} }
    if ($app) { try { $app.Quit() } catch {} }
    Release-ComObject $document
    Release-ComObject $app
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
}

function Invoke-ExcelExport {
  param([string]$Source, [string]$Pdf)
  $app = $null
  $workbook = $null
  try {
    $app = New-Object -ComObject Excel.Application
    $app.Visible = $false
    $app.DisplayAlerts = $false
    $workbook = $app.Workbooks.Open($Source, 0, $true)
    $workbook.ExportAsFixedFormat(0, $Pdf)
    $texts = [Collections.Generic.List[string]]::new()
    foreach ($sheet in $workbook.Worksheets) {
      $used = $sheet.UsedRange
      for ($row = 1; $row -le $used.Rows.Count; $row++) {
        for ($column = 1; $column -le $used.Columns.Count; $column++) {
          $texts.Add([string]$used.Cells.Item($row, $column).Text)
        }
      }
    }
    return [ordered]@{
      application = Get-ApplicationInfo $app
      loadedText = ($texts -join "`t")
    }
  } finally {
    if ($workbook) { try { $workbook.Close($false) } catch {} }
    if ($app) { try { $app.Quit() } catch {} }
    Release-ComObject $workbook
    Release-ComObject $app
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
}

function Invoke-PowerPointExport {
  param([string]$Source, [string]$Pdf)
  $app = $null
  $presentation = $null
  try {
    $app = New-Object -ComObject PowerPoint.Application
    $presentation = $app.Presentations.Open($Source, -1, 0, 0)
    $presentation.SaveAs($Pdf, 32)
    $texts = [Collections.Generic.List[string]]::new()
    foreach ($slide in $presentation.Slides) {
      foreach ($shape in $slide.Shapes) {
        try {
          if ($shape.HasTextFrame -and $shape.TextFrame.HasText) {
            $texts.Add([string]$shape.TextFrame.TextRange.Text)
          }
          if ($shape.HasTable -eq -1) {
            for ($row = 1; $row -le $shape.Table.Rows.Count; $row++) {
              for ($column = 1; $column -le $shape.Table.Columns.Count; $column++) {
                $cell = $shape.Table.Cell($row, $column)
                if ($cell.Shape.HasTextFrame -and $cell.Shape.TextFrame.HasText) {
                  $texts.Add([string]$cell.Shape.TextFrame.TextRange.Text)
                }
              }
            }
          }
        } catch {
        }
      }
    }
    return [ordered]@{
      application = Get-ApplicationInfo $app
      loadedText = ($texts -join "`n")
      slideCount = [int]$presentation.Slides.Count
    }
  } finally {
    if ($presentation) { try { $presentation.Close() } catch {} }
    if ($app) { try { $app.Quit() } catch {} }
    Release-ComObject $presentation
    Release-ComObject $app
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
}

function Get-PdfPages {
  param([string]$Pdf)
  $output = & $pdfinfo $Pdf 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    throw "pdfinfo failed for $Pdf`n$output"
  }
  if ($output -notmatch '(?m)^Pages:\s+(\d+)') {
    throw "pdfinfo did not report a page count for $Pdf"
  }
  return [int]$Matches[1]
}

function Get-Creator {
  param([string]$Pdf)
  $output = & $pdfinfo $Pdf 2>&1 | Out-String
  if ($output -match '(?m)^Creator:[ \t]*(.*)$') {
    return $Matches[1].Trim()
  }
  return ''
}

function Invoke-PdfInspector {
  param([string]$Pdf)
  $raw = & $python $pdfInspector $Pdf
  if ($LASTEXITCODE -ne 0) {
    throw "PDF text inspection failed for $Pdf"
  }
  return ($raw | Out-String | ConvertFrom-Json)
}

function Get-PngMetrics {
  param([string]$Path)
  Add-Type -AssemblyName System.Drawing
  $bitmap = [Drawing.Bitmap]::new($Path)
  try {
    $stride = [Math]::Max(1, [Math]::Floor([Math]::Min($bitmap.Width, $bitmap.Height) / 200))
    $samples = 0
    $ink = 0
    $colors = [Collections.Generic.HashSet[int]]::new()
    for ($y = 0; $y -lt $bitmap.Height; $y += $stride) {
      for ($x = 0; $x -lt $bitmap.Width; $x += $stride) {
        $color = $bitmap.GetPixel($x, $y)
        $samples++
        $colors.Add($color.ToArgb()) | Out-Null
        if (($color.R -lt 245) -or ($color.G -lt 245) -or ($color.B -lt 245)) {
          $ink++
        }
      }
    }
    return [ordered]@{
      path = $Path
      width = $bitmap.Width
      height = $bitmap.Height
      samples = $samples
      inkRatio = if ($samples -gt 0) { [Math]::Round($ink / $samples, 6) } else { 0 }
      uniqueColors = $colors.Count
    }
  } finally {
    $bitmap.Dispose()
  }
}

function Stop-NewOfficeProcesses {
  $newProcesses = @()
  foreach ($name in $officeProcessNames) {
    Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object {
      if (-not $beforeProcesses.ContainsKey($_.Id)) {
        $newProcesses += $_
      }
    }
  }
  $stopped = @()
  foreach ($process in $newProcesses) {
    $stopped += [ordered]@{ name = $process.ProcessName; id = $process.Id }
    try {
      Stop-Process -Id $process.Id -Force -ErrorAction Stop
    } catch {
    }
  }
  return $stopped
}

$report = [ordered]@{
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  status = 'running'
  scope = 'WPS/Office COM open, PDF export, Poppler render and nonblank image check'
  requestedProvider = $RequireProvider
  requireCoreApplications = [bool]$RequireCoreApplications
  sourceDir = $sourceRoot
  outputDir = $outputRoot
  tools = [ordered]@{
    pdfinfo = $pdfinfo
    pdftoppm = $pdftoppm
    python = $python
  }
  results = @()
  providerSummary = @()
  applicationTypes = @()
  cleanup = $null
  error = $null
}

try {
  foreach ($case in $cases) {
    $source = Join-Path $sourceRoot $case.Name
    if (-not (Test-Path -LiteralPath $source)) {
      throw "Golden sample missing: $source"
    }
    $pdf = Join-Path $outputRoot "$($case.Id).pdf"
    if (Test-Path -LiteralPath $pdf) {
      Remove-Item -LiteralPath $pdf -Force
    }

    $export = switch ($case.Type) {
      'document' { Invoke-WordExport $source $pdf }
      'spreadsheet' { Invoke-ExcelExport $source $pdf }
      'presentation' { Invoke-PowerPointExport $source $pdf }
    }

    $actualProvider = [string]$export.application.providerId
    if ($RequireProvider -ne 'Any' -and $actualProvider -ne $RequireProvider.ToLowerInvariant()) {
      throw "Office provider mismatch: requested $RequireProvider, received $($export.application.provider) from $($export.application.path)"
    }

    if (-not (Test-Path -LiteralPath $pdf)) {
      throw "PDF export did not produce $pdf"
    }

    $pageCount = Get-PdfPages $pdf
    $creator = Get-Creator $pdf
    $pdfInspection = Invoke-PdfInspector $pdf
    $normalizedLoadedText = ([string]$export.loadedText) -replace '\s+', ' '
    $normalizedPdfText = ([string]$pdfInspection.text) -replace '\s+', ' '
    $markerResults = @()
    foreach ($marker in $case.Markers) {
      $markerResults += [ordered]@{
        marker = $marker
        loadedInApplication = $normalizedLoadedText.Contains($marker)
        extractableFromPdf = $normalizedPdfText.Contains($marker)
      }
    }

    $prefix = Join-Path $renderRoot "$($case.Id)-page"
    Get-ChildItem -Path "$prefix-*.png" -ErrorAction SilentlyContinue |
      Remove-Item -Force
    & $pdftoppm -png -r 144 $pdf $prefix
    if ($LASTEXITCODE -ne 0) {
      throw "pdftoppm failed for $pdf"
    }
    $images = @(
      Get-ChildItem -Path "$prefix-*.png" |
        Sort-Object Name |
        ForEach-Object { Get-PngMetrics $_.FullName }
    )

    $checks = [ordered]@{
      sourceExists = $true
      pdfExists = (Test-Path -LiteralPath $pdf)
      pdfBytesPositive = (Get-Item -LiteralPath $pdf).Length -gt 0
      pagesPositive = $pageCount -gt 0
      imagesMatchPages = $images.Count -eq $pageCount
      allImagesNonblank = @($images | Where-Object {
        $_.width -le 0 -or $_.height -le 0 -or $_.inkRatio -le 0.0005 -or $_.uniqueColors -lt 3
      }).Count -eq 0
      allMarkersLoadedInApplication = @($markerResults | Where-Object {
        -not $_.loadedInApplication
      }).Count -eq 0
      allMarkersExtractableFromPdf = @($markerResults | Where-Object {
        -not $_.extractableFromPdf
      }).Count -eq 0
      pdfTextExtractable = [bool]$pdfInspection.extractable
    }
    if ($case.Type -eq 'presentation') {
      $checks.slidesMatchPdfPages = [int]$export.slideCount -eq $pageCount
    }
    $passed = @($checks.Values | Where-Object { $_ -ne $true }).Count -eq 0

    $report.results += [ordered]@{
      id = $case.Id
      type = $case.Type
      source = $source
      pdf = $pdf
      pdfBytes = (Get-Item -LiteralPath $pdf).Length
      pageCount = $pageCount
      creator = $creator
      application = $export.application
      slideCount = $export.slideCount
      markers = $markerResults
      pdfText = [ordered]@{
        extractable = [bool]$pdfInspection.extractable
        chars = [int]$pdfInspection.textChars
        encrypted = [bool]$pdfInspection.encrypted
      }
      images = $images
      checks = $checks
      passed = $passed
    }
  }
  $report.applicationTypes = @(
    $report.results |
      ForEach-Object { [string]$_.type } |
      Sort-Object -Unique
  )
  if ($RequireCoreApplications) {
    $missingTypes = @(
      @('document', 'spreadsheet', 'presentation') |
        Where-Object { $_ -notin $report.applicationTypes }
    )
    if ($missingTypes.Count -gt 0) {
      throw "Office acceptance is missing core application types: $($missingTypes -join ', ')"
    }
  }
  $failed = @($report.results | Where-Object { -not $_.passed })
  $report.status = if ($failed.Count -eq 0) { 'passed' } else { 'failed' }
  if ($failed.Count -gt 0) {
    $report.error = "One or more Office render checks failed: $($failed.Id -join ', ')"
  }
} catch {
  $report.status = 'failed'
  $report.error = $_.Exception.Message
} finally {
  $report.providerSummary = @(
    $report.results |
      Group-Object { [string]$_.application.providerId } |
      ForEach-Object {
        [ordered]@{
          providerId = [string]$_.Name
          provider = [string]$_.Group[0].application.provider
          cases = [int]$_.Count
        }
      }
  )
  $report.cleanup = [ordered]@{
    stoppedNewProcesses = @(Stop-NewOfficeProcesses)
  }
  $json = $report | ConvertTo-Json -Depth 12
  [IO.File]::WriteAllText($jsonPath, $json, [Text.UTF8Encoding]::new($false))
}

if ($report.status -ne 'passed') {
  Write-Error $report.error
  exit 1
}

Write-Output $jsonPath
