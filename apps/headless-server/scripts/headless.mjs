#!/usr/bin/env node
import { createHeadlessServer } from '../src/server.mjs'

const args = new Set(process.argv.slice(2))
if (args.has('--lite')) {
  process.env.AIRI_ENGINE = 'lite'
}

const srv = await createHeadlessServer()
const info = await srv.start()
console.info(`[airi-headless] listening at http://${info.host}:${info.port}`)
console.info(`[airi-headless] engine=${info.engineInfo.engineType} dataDir=${info.cfg.dataDir}`)
if (info.cfg.webDir) {
  console.info(`[airi-headless] web UI available at http://${info.host}:${info.port}/#/opencode`)
}

const shutdown = async () => {
  await srv.stop()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
