// bug4 迁移脚本：给已有的 qq-history.jsonl 补 kind 字段（chat / work）。
//
// 背景：DSH/team/scheduler/engineer 的工单和执行叙述以前和真人聊天写在同一份
// qq-history.jsonl，且 convo=private:<主人>，所以私聊里混进了「【矿井模型迭代 · 例行工单】」
// 和 "I'll re-read the SOP first…" 之类的执行中间叙述。brain 修好后会在写入口/读出口
// 都标 kind，但历史行没有 kind，需要跑一次本脚本补齐。
//
// 用法：先停 brain（否则会跟正在追加的行竞争），再
//   node clean-qq-history.mjs            # 备份 + 重写
//   node clean-qq-history.mjs --dry-run  # 只统计不写
// 备份文件名带时间戳，写完后打印 chat/work 计数。

import fs from 'node:fs'
import path from 'node:path'

import { classifyQqKind } from './qq-history-kind.mjs'

const HISTORY_PATH = 'C:\\tmp\\airi-qq-brain\\qq-history.jsonl'

function stamp() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function main() {
  const dryRun = process.argv.includes('--dry-run')
  if (!fs.existsSync(HISTORY_PATH)) {
    console.error('history not found:', HISTORY_PATH)
    process.exit(1)
  }
  const raw = fs.readFileSync(HISTORY_PATH, 'utf8')
  const lines = raw.split(/\r?\n/)
  const out = []
  let total = 0
  let chat = 0
  let work = 0
  let unparsable = 0
  const byConvoWork = {}
  const changed = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) {
      out.push(line)
      continue
    }
    let rec
    try {
      rec = JSON.parse(line)
    }
    catch {
      unparsable++
      out.push(line)
      continue
    }
    total++
    const kind = classifyQqKind({ ...rec, text: String(rec.text || ''), convo: String(rec.convo || '') })
    if (kind === 'work') {
      work++
      const key = String(rec.convo || '(none)')
      byConvoWork[key] = (byConvoWork[key] || 0) + 1
      if (changed.length < 30)
        changed.push({ line: i + 1, text: String(rec.text || '').slice(0, 70), kind })
    }
    else {
      chat++
    }
    out.push(JSON.stringify({ ...rec, kind }))
  }

  console.log(`total=${total} chat=${chat} work=${work} unparsable=${unparsable} dryRun=${dryRun}`)
  console.log('work by convo:', JSON.stringify(byConvoWork))
  for (const c of changed)
    console.log(`  work line ${c.line}: ${c.text.replace(/\s+/g, ' ')}`)

  if (dryRun)
    return

  const backup = path.join(path.dirname(HISTORY_PATH), `qq-history.bak-kind-${stamp()}.jsonl`)
  fs.copyFileSync(HISTORY_PATH, backup)
  fs.writeFileSync(HISTORY_PATH, `${out.join('\n').replace(/\n+$/, '')}\n`, 'utf8')
  console.log('backup:', backup)
  console.log('rewritten:', HISTORY_PATH, fs.statSync(HISTORY_PATH).size, 'bytes')
}

main()
