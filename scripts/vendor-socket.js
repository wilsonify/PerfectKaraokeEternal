#!/usr/bin/env node
/*
 * Copy the official Socket.IO browser bundle into js/vendor/.
 *
 * The guest page talks to a real KaraokeEternal server, which uses Socket.IO 4.
 * Rather than reimplement that protocol, the page loads the official client
 * from this repository: no runtime install and no build step are needed.
 *
 * Usage: node scripts/vendor-socket.js
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE = 'socket.io-client'
const VERSION = '4.8.4'
const SOURCE = join(ROOT, 'node_modules', PACKAGE, 'dist', 'socket.io.min.js')
const DESTINATION = join(ROOT, 'js', 'vendor', 'socket.io.min.js')
const LICENSE = join(ROOT, 'node_modules', PACKAGE, 'LICENSE')
const LICENSE_DESTINATION = join(ROOT, 'js', 'vendor', 'socket.io.LICENSE.txt')

const installed = JSON.parse(readFileSync(join(ROOT, 'node_modules', PACKAGE, 'package.json'), 'utf8'))

if (installed.version !== VERSION) {
  throw new Error(`Expected ${PACKAGE}@${VERSION}, found ${installed.version}. Update VERSION in this script.`)
}

mkdirSync(dirname(DESTINATION), { recursive: true })
copyFileSync(SOURCE, DESTINATION)
copyFileSync(LICENSE, LICENSE_DESTINATION)

console.log(`Copied ${PACKAGE}@${VERSION} to js/vendor/socket.io.min.js`)
