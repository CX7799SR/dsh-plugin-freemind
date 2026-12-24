# dsh-plugin-freemind

> 给 **DeepSeek Harness** 用的「零积分外包」插件：把摘要、翻译、润色、改格式、出初稿这类机械活，交给 [FreeMind](https://github.com/CX7799SR/free-mind) 的免费模型链（0 积分、自动降级），主模型只做审校和决策。

![type](https://img.shields.io/badge/type-dsh%20plugin-2563eb) ![license](https://img.shields.io/badge/license-MIT-059669)

## 为什么做这个

学生和科研日常里，一大半重复劳动其实是「看一眼就能验收」的机械活：长文摘要、中英互译、润色、压缩扩写、转 JSON / CSV / 表格、抽标签、日志初判、出初稿、校对、转 LaTeX……

这些活如果全让主模型做，token 哗哗烧；如果手动丢给各个免费平台，又要在不同网页 / Key 之间来回切。

FreeMind（fm.py）已经把 20+ 个免费 Provider 聚合成一条自动降级链，并封装了 33 个预设任务。本插件把它接进 DeepSeek Harness：Agent 在对话里遇到机械活，可以直接调用这 4 个工具外包出去，拿到结果后自己验收。

## 它注册了什么

| 工具 | 作用 | 对应 fm.py 命令 |
| --- | --- | --- |
| `freemind_ask` | 单轮提问交给免费模型链（可指定 system / model / maxTokens） | `fm.py ask` |
| `freemind_task` | 跑 33 个预设任务之一：`sum` `keypoints` `zh2en` `en2zh` `polish` `short` `expand` `deai` `json` `csv` `classify` `tags` `log` `regex` `code` `fix` `commit` `outline` `title` `mail` `qa` `terms` `proof` `tex` `table` `diff` `plan` `concept` `brainstorm` `rework` `answer` 等 | `fm.py task <name>` |
| `freemind_health` | 体检各免费通道（是否有 Key、HTTP 是否可达、默认模型） | `fm.py doctor` |
| `freemind_stats` | 看省了多少 token、调用次数、缓存条目 | `fm.py stats` |

每次调用返回结果时，会附上行尾标注：`—— 免费通道 bupt:qwen3.8-27b · 0.5s · 0 积分 · 任务 polish`。

## 前置条件

1. **Node.js 24.22.3+**（`@deepseek-ai/dsh-tools@0.3.0-rc.4` 要求的运行环境；已在 v24.22.3 实测通过）
2. **FreeMind** 已配置好：`C:\Users\<你>\.freemind\fm.py` + 同目录 `keys.json`
   - 下载 / 说明：<https://github.com/CX7799SR/free-mind>
   - 自检：`python fm.py doctor` 能看到可用通道即可

## 安装

```bash
# 本地目录安装
dsh plugin --profile desktop add ./dsh-plugin-freemind

# 或直接从 GitHub 安装
dsh plugin --profile desktop add github:CX7799SR/dsh-plugin-freemind
```

验证配置层已生效：

```bash
dsh --profile desktop --dump-config   # 应出现 "# == dsh-plugin-freemind" 层
```

## 配置

在 DeepSeek Harness 的「插件」页找到 **FreeMind 零积分外包**，可热改，不用重启：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `fmPath` | `~/.freemind/fm.py` | fm.py 绝对路径（留空用默认） |
| `pythonPath` | Windows：`python`；其他：`python3` | Python 解释器 |
| `timeoutMs` | `180000` | 单次调用超时（毫秒）；`doctor` 体检可能需要 1–2 分钟 |

## 在对话里怎么用

直接像平时一样提需求，模型会自己选择是否外包；也可以点名：

- 「把这段论文摘要翻成中文并压缩成 5 条要点」→ `freemind_task(zh2en / sum)`
- 「用 freemind_health 看看现在哪家免费通道能用」
- 「这段报错日志先用免费模型初判一下」→ `freemind_task(task: "log")`
- 「用 freemind_stats 看看这周省了多少 token」

**使用原则：免费模型出料，主模型验收。** 错一眼能看出来的全外包；数学物理推导最终答案、代码 bug 根因、安全结论、终稿判断留给自己。

## 架构

```
用户 ──▶ DeepSeek Harness（主模型 / Agent）
              │  ctx.tools.register(defineTool(...))
              ▼
       dsh-plugin-freemind
              │  spawn: python fm.py <subcommand> --json
              ▼
         FreeMind (fm.py)
              │  按优先级挑第一个可用的
              ▼
   bupt ─▶ zhipu ─▶ modelscope ─▶ pollinations ─▶ …（20+ Provider）
              │  429 / 超时 / 不可用 → 自动切下一家
              ▼
   text + meta（provider / model / ms / cached / failovers）
```

## 设计取舍

- **为什么调 CLI 而不是 import fm.py？** fm.py 是零依赖单文件 Python，天然隔离；插件坏了不影响 Harness，fm.py 更新也不用改插件。
- **为什么只注册工具？** 遵循 DeepSeek Harness「一切皆插件」契约：`inject = ['tools']` + `ctx.tools.register(defineTool(...))`，所有注册随插件卸载自动回收。
- **为什么输出 string？** `output.schema = { type: 'string' }`，模型直接看文本即可；通道信息折叠在一行页脚里，不污染正文。
- **失败时怎么办？** fmPath 不存在 / 超时 / 退出码非 0 都会给出明确中文提示，Agent 可继续走自己的逻辑。

## 开发与自测

```bash
cd dsh-plugin-freemind
npm install
node test/smoke.mjs
```

`smoke.mjs` 用模拟的 Cordis 上下文验证：4 个工具注册成功、参数校验生效、真实调用 `fm.py stats`、缺失 fm.py 时有明确报错。

**验证记录（2026-12-24，Node v24.22.3）**：全套宿主依赖（`@deepseek-ai/dsh-tools@0.3.0-rc.4`、`cordis@~4.2.1`、`schemastery`）正常加载；`smoke.mjs` 全绿；真实调用 `freemind_task(task: "polish")` 经免费通道 `bupt:qwen3.8-27b` 返回，0 积分。剩余未覆盖项：尚未在完整 `dsh` CLI 进程中加载 `cordis.patch.yml` bundle（本机无 dsh CLI 可执行文件）。

## Roadmap

- **v0.2**：`freemind_batch`（目录批量跑，断点续跑）；把 FreeMind 的 Provider 链包装成 DSH 的模型提供方，在模型选择器里直接出现「FreeMind」。
- **v0.3**：给 Agent 的「外包判断」Skill；UI 卡片展示本次任务省下的 token 数。

## License

MIT © 2026 CaoYuxiang