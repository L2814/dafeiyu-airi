/**
 * Stage E CLI runner — repeatable zero-pnpm benchmark execution:
 *   node apps/headless-server/src/agent-core/benchmark-runner.mjs [--label baseline] [--out-dir <dir>] [--baseline <file.json>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { compareBenchmarkReports, formatBenchmarkReportMarkdown, runBenchmarkSuite } from './benchmark.mjs'

function parseArgs(argv) {
  const opts = { label: 'baseline', outDir: '', baselineFile: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--label' && argv[i + 1]) opts.label = argv[++i]
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i]
    else if (a === '--baseline' && argv[i + 1]) opts.baselineFile = argv[++i]
  }
  return opts
}

const opts = parseArgs(process.argv.slice(2))
const report = await runBenchmarkSuite({ label: opts.label })

let diff = null
if (opts.baselineFile) {
  if (!existsSync(opts.baselineFile)) {
    console.error(`[benchmark] baseline file not found: ${opts.baselineFile}`)
    process.exit(2)
  }
  const baseline = JSON.parse(readFileSync(opts.baselineFile, 'utf8'))
  diff = compareBenchmarkReports(baseline, report)
}

const md = formatBenchmarkReportMarkdown(report, diff)

if (opts.outDir) {
  mkdirSync(opts.outDir, { recursive: true })
  const baseName = opts.label.replace(/[^a-zA-Z0-9._-]+/g, '-')
  writeFileSync(join(opts.outDir, `${baseName}-report.json`), JSON.stringify(report, null, 2), 'utf8')
  writeFileSync(join(opts.outDir, `${baseName}-report.md`), md, 'utf8')
  if (diff) {
    writeFileSync(join(opts.outDir, `${baseName}-diff.json`), JSON.stringify(diff, null, 2), 'utf8')
  }
}

console.log(`BENCHMARK ${report.label}: ${report.passed}/${report.total} passed (passRate=${(report.passRate * 100).toFixed(1)}%, duration=${report.totalDurationMs}ms)`)
if (diff) {
  console.log(`DIFF vs baseline: regressed=${diff.regressed}, passRateDelta=${diff.passRateDelta}, newlyFailed=${diff.newlyFailed.join(',') || 'none'}`)
}
if (report.failed > 0 || diff?.regressed) {
  process.exit(1)
}
