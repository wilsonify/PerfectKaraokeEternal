import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

test('the vendored Socket.IO client matches the declared devDependency', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const declared = pkg.devDependencies['socket.io-client']

  assert.equal(declared, '4.8.4')

  const bundle = readFileSync(join(ROOT, 'js', 'vendor', 'socket.io.min.js'), 'utf8')

  assert.match(bundle, /Socket\.IO v4\.8\.4/)
  assert.match(bundle, /Released under the MIT License/)
  // The browser file is the official standalone UMD build: it must not rely on
  // a bundler to resolve imports.
  assert.doesNotMatch(bundle, /^\s*import\s/m)
  assert.match(bundle, /\.io=n\(\)/)

  const license = readFileSync(join(ROOT, 'js', 'vendor', 'socket.io.LICENSE.txt'), 'utf8')
  assert.match(license, /MIT License/)
  assert.match(license, /Guillermo Rauch/)
})

test('the guest page loads the Socket.IO client before its own module', () => {
  const html = readFileSync(join(ROOT, 'guest.html'), 'utf8')
  const client = html.indexOf('js/vendor/socket.io.min.js')
  const guest = html.indexOf('js/guest/guest.js')

  assert.ok(client !== -1, 'socket.io bundle is referenced')
  assert.ok(guest !== -1, 'guest module is referenced')
  assert.ok(client < guest, 'socket.io bundle loads first')
  assert.match(html, /<script type="module" src="\/?js\/guest\/guest\.js"><\/script>/)
})
