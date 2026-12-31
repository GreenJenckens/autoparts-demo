import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Use the real Fastify checkout against our E2E DB, injecting only an offline search adapter.
// It cannot order, read live env files, or replace the adapter in any production process.
export async function fixtureCatalogApi(article: string) {
  const root = process.cwd()
  const requireRoot = createRequire(resolve(root, 'package.json'))
  const child = fork(resolve(root, 'apps/api/test-support/e2e-catalog-fixture.mts'), [article], {
    cwd: root, execArgv: ['--import', pathToFileURL(requireRoot.resolve('tsx')).href],
    stdio: ['ignore','ignore','inherit','ipc'],
    env: { NODE_ENV:'test', DATABASE_URL:process.env.DATABASE_URL, SYSTEMROOT:process.env.SYSTEMROOT,
      PATH:process.env.PATH, TEMP:process.env.TEMP, TMP:process.env.TMP },
  })
  try {
    const port = await new Promise<string>((done,fail)=>{
      const timeout = setTimeout(()=>fail(new Error('Fixture API took too long to start')),15000)
      child.once('exit',code=>{clearTimeout(timeout);fail(new Error('Fixture API exited: '+code))})
      child.once('error',e=>{clearTimeout(timeout);fail(e)})
      child.once('message',(m: {address?:string})=>{
        clearTimeout(timeout)
        if (!m.address || !/^http:\/\/127\.0\.0\.1:\d+$/.test(m.address)) fail(new Error('Invalid local address'))
        else done(m.address)
      })
    })
    return { origin:port, stop:()=>{if(child.connected) child.disconnect()} }
  } catch (e) { child.kill(); throw e }
}
