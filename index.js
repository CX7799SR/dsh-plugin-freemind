/**
 * dsh-plugin-freemind — DeepSeek Harness 的「FreeMind 零积分外包」插件。
 *
 * 设计一句话：把不需要主模型脑力、但量大重复的机械活（摘要 / 翻译 / 润色 /
 * 改格式 / 出初稿），通过已有开源项目 FreeMind (fm.py) 的免费模型降级链完成，
 * 主模型只负责验收与决策。
 *
 * 插件只注册 4 个模型可调用的工具：
 *   - freemind_ask    单轮提问，交给免费模型链（可指定 model）
 *   - freemind_task   跑 fm.py 的 33 个预设任务之一（sum / zh2en / json / ...）
 *   - freemind_health 体检：看当前哪些免费通道可用（fm.py doctor）
 *   - freemind_stats  看省了多少 token、多少次调用（fm.py stats）
 *
 * 契约：DeepSeek Harness 插件 = 导出 apply(ctx) 的模块；依赖 tools 服务时
 * 需声明 inject = ['tools']，并通过 ctx.tools.register(defineTool(...)) 注册。
 * 所有注册都走 ctx / ctx.effect，插件卸载时自动撤销。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'

/** 插件名：必须与 package.json 的 name、cordis.patch.yml 的 id 保持一致。 */
export const name = 'dsh-plugin-freemind'

/** 依赖的宿主服务：tools 就绪后本插件才会加载。 */
export const inject = ['tools']

const IS_WIN = process.platform === 'win32'
const DEFAULT_FM_PATH = path.join(os.homedir(), '.freemind', 'fm.py')
const DEFAULT_PYTHON = IS_WIN ? 'python' : 'python3'
const MAX_OUTPUT_CHARS = 24_000

/**
 * 插件配置。`.volatile()` 表示可在 Plugins 页热改，无需重启；
 * 每次调用执行时用 `.get()` 读当前值。
 */
export const Config = Schema.object({
  fmPath: Schema.string().default('').volatile(),
  pythonPath: Schema.string().default('').volatile(),
  timeoutMs: Schema.number().default(180_000).volatile(),
})

/** 兼容：配置字段可能被包成 Volatile 引用，也可能就是普通值。 */
function cfgValue(config, key, fallback) {
  let v = config ? config[key] : undefined
  if (v && typeof v.get === 'function') {
    try { v = v.get() } catch { v = undefined }
  }
  if (v === undefined || v === null || v === '') return fallback
  return v
}

function resolvePaths(config) {
  return {
    fmPath: String(cfgValue(config, 'fmPath', DEFAULT_FM_PATH)),
    python: String(cfgValue(config, 'pythonPath', DEFAULT_PYTHON)),
    timeoutMs: Number(cfgValue(config, 'timeoutMs', 180_000)) || 180_000,
  }
}

function clip(text, limit = MAX_OUTPUT_CHARS) {
  if (text.length <= limit) return text
  return text.slice(0, limit) + `\n\n…（输出过长，已截断，全文共 ${text.length} 字符）`
}

/** 运行 `python fm.py ...`，收集 stdout / stderr；超时会杀掉子进程。 */
function runFm(config, fmArgs) {
  const { fmPath, python, timeoutMs } = resolvePaths(config)
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(fmPath)) {
      reject(new Error(
        `找不到 FreeMind 脚本：${fmPath}\n` +
        `请先安装 FreeMind（https://github.com/CX7799SR/free-mind），` +
        `或在 DeepSeek Harness 的插件设置里把 fmPath 改成 fm.py 的真实路径。`
      ))
      return
    }
    let child
    try {
      child = spawn(python, [fmPath, ...fmArgs], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      reject(new Error(`启动 Python 失败（${python}）：${err.message}`))
      return
    }
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      reject(new Error(`fm.py 调用超时（>${Math.round(timeoutMs / 1000)}s）：fm ${fmArgs[0]} …`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`无法运行 ${python}：${err.message}。请在插件设置里检查 pythonPath。`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`fm.py 退出码 ${code}\n${(stderr || stdout).trim().slice(0, 2000)}`))
    })
  })
}

/** 从 fm.py --json 输出里解析 JSON（容忍前面混入的非 JSON 行）。 */
function parseJsonLoose(text) {
  const s = text.trim()
  try { return JSON.parse(s) } catch { /* fallthrough */ }
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)) } catch { /* fallthrough */ }
  }
  return null
}

function fmtMeta(meta, extra = '') {
  if (!meta) return ''
  const prov = meta.provider ? `${meta.provider}:${meta.model ?? ''}` : (meta.model ?? '')
  const parts = []
  if (prov) parts.push(`免费通道 ${prov}`)
  if (typeof meta.ms === 'number') parts.push(`${(meta.ms / 1000).toFixed(1)}s`)
  parts.push('0 积分')
  if (meta.cached) parts.push('命中缓存')
  if (extra) parts.push(extra)
  return `\n\n—— ${parts.join(' · ')}`
}

export function apply(ctx, config = {}) {
  // ---------------------------------------------------------------- ask
  ctx.tools.register(defineTool({
    name: 'freemind_ask',
    description:
      '把一条「不需要主模型脑力」的机械任务外包给 FreeMind 的免费模型链（0 积分、自动降级）。' +
      '适合：改写、翻译、摘要、抽取、分类、起草、格式化、看一眼就能验收的初稿。' +
      '不适合：数学推导最终答案、代码 bug 根因、安全结论、需要高标准判断的终稿——那些留给自己做。' +
      '返回免费模型的回答，并附带使用通道与耗时。',
    parameters: {
      prompt: { type: 'string', required: true, description: '要外包的任务文本 / 问题' },
      system: { type: 'string', description: '可选：system 提示词（规定角色、输出格式）' },
      model: { type: 'string', description: '可选：指定模型，例如 zhipu:glm-4-flash、bupt:qwen3.8-27b' },
      maxTokens: { type: 'number', description: '可选：最大输出 token，默认 1024' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const fmArgs = ['ask', String(args.prompt), '--json']
      if (args.system) fmArgs.push('--system', String(args.system))
      if (args.model) fmArgs.push('-m', String(args.model))
      if (args.maxTokens) fmArgs.push('--max-tokens', String(Math.max(1, Math.floor(args.maxTokens))))
      const { stdout } = await runFm(config, fmArgs)
      const data = parseJsonLoose(stdout)
      if (!data || typeof data.text !== 'string') return clip(stdout.trim() || '（免费模型返回为空）')
      return clip(data.text.trim() + fmtMeta(data.meta))
    },
  }))

  // --------------------------------------------------------------- task
  ctx.tools.register(defineTool({
    name: 'freemind_task',
    description:
      '跑 FreeMind 的一个预设任务（33 个，0 积分、自动选免费通道）。常用任务名：' +
      'sum 长文摘要 · keypoints 提炼要点 · zh2en 中译英 · en2zh 英译中 · polish 润色 · ' +
      'short 压缩 · expand 扩写 · deai 去AI味 · json 转JSON · csv 转CSV · classify 分类 · ' +
      'tags 抽标签 · log 日志根因初判 · regex 正则草稿 · code 代码解释 · fix 改错 · ' +
      'commit 提交信息 · outline 大纲 · terms 术语表 · proof 校对 · tex 转LaTeX · ' +
      'table 转表格 · diff 文本比对 · plan 分步清单 · concept 概念讲解 · brainstorm 点子 · ' +
      'rework 按反馈改稿 · answer 通用问答初稿。输入用 text 或 file 二选一。',
    parameters: {
      task: { type: 'string', required: true, description: '预设任务名，例如 sum、zh2en、json、keypoints' },
      text: { type: 'string', description: '输入文本（与 file 二选一）' },
      file: { type: 'string', description: '输入文件的绝对路径（与 text 二选一）' },
      model: { type: 'string', description: '可选：指定模型，例如 bupt:qwen3.8-27b' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const task = String(args.task).trim()
      if (!task) throw new Error('缺少 task 参数')
      if (!args.text && !args.file) throw new Error('需要提供 text 或 file 其中之一')
      const fmArgs = ['task', task]
      if (args.file) fmArgs.push('-f', String(args.file))
      else fmArgs.push('-t', String(args.text))
      if (args.model) fmArgs.push('-m', String(args.model))
      fmArgs.push('--json')
      const { stdout } = await runFm(config, fmArgs)
      const data = parseJsonLoose(stdout)
      if (!data || typeof data.text !== 'string') return clip(stdout.trim() || '（免费模型返回为空）')
      return clip(data.text.trim() + fmtMeta(data.meta, `任务 ${data.task ?? task}`))
    },
  }))

  // ------------------------------------------------------------- health
  ctx.tools.register(defineTool({
    name: 'freemind_health',
    description:
      'FreeMind 免费通道体检：列出各 Provider 是否有 Key、HTTP 是否可达、默认模型，' +
      '用来判断当前哪个免费模型能用。等价于运行 `fm.py doctor`。',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const { stdout } = await runFm(config, ['doctor'])
      return clip(stdout.trim() || '（doctor 无输出）')
    },
  }))

  // -------------------------------------------------------------- stats
  ctx.tools.register(defineTool({
    name: 'freemind_stats',
    description:
      '查看 FreeMind 省了多少 token：调用次数、输入/输出 token、缓存条目、按模型的明细。' +
      '等价于运行 `fm.py stats`。',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const { stdout } = await runFm(config, ['stats'])
      return clip(stdout.trim() || '（还没有调用记录）')
    },
  }))
}