import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.js'

const registered = new Map()
const ctx = {
  tools: {
    register(tool) {
      registered.set(tool.name ?? tool.definition?.name, tool)
    },
  },
}

plugin.apply(ctx, {})

const names = [...registered.keys()]
console.log('registered tools:', names.join(', '))
assert.equal(names.length, 4, '应注册 4 个工具')
for (const t of ['freemind_ask', 'freemind_task', 'freemind_health', 'freemind_stats']) {
  assert.ok(registered.has(t), `缺少工具 ${t}`)
}

const call = (map, name, args) => {
  const tool = map.get(name)
  const run = tool.execute ?? tool.definition?.execute
  assert.equal(typeof run, 'function', `${name} 应有 execute`)
  return run(args)
}

const fmDefault = path.join(os.homedir(), '.freemind', 'fm.py')
if (fs.existsSync(fmDefault)) {
  const out = await call(registered, 'freemind_stats', {})
  assert.equal(typeof out, 'string')
  assert.ok(out.includes('fm'), 'stats 输出应来自 fm.py')
  console.log('freemind_stats ok →', out.split('\n').slice(0, 3).join(' | '))

  await assert.rejects(
    () => call(registered, 'freemind_task', { task: 'sum' }),
    /text 或 file/,
    '缺输入应报错'
  )
  console.log('freemind_task 参数校验 ok')
} else {
  console.log('未检测到 fm.py，跳过真实调用测试：', fmDefault)
}

// 错误路径：fmPath 指向不存在的文件，应给出明确提示
const badRegistered = new Map()
plugin.apply(
  { tools: { register(t) { badRegistered.set(t.name ?? t.definition?.name, t) } } },
  { fmPath: path.join(os.tmpdir(), '__no_such_fm__.py') }
)
await assert.rejects(
  () => call(badRegistered, 'freemind_stats', {}),
  /找不到 FreeMind 脚本/,
  'fmPath 不存在应给出明确提示'
)
console.log('缺失 fm.py 的错误提示 ok')

console.log('SMOKE OK')