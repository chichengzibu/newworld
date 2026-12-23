#!/usr/bin/env node
/**
 * New World Mock LLM Server (P1-T1.4)
 *
 * 模拟 OpenAI chat/completions 端点,返回可控响应。
 * 用法:
 *   node scripts/mock-llm-server.mjs [port]
 *   默认端口 9999; 端口解析优先级: 命令行参数 > MOCK_LLM_PORT 环境变量 > 9999 (inc-405)
 *
 * 行为:
 *   - POST /v1/chat/completions:返回 { choices: [{ message: { content: "MOCK_RESPONSE_<ts>" } }] }
 *   - 指令含 magic marker [NW_E2E_SUCCESS] 时:返回确定性成功步骤链(clipboard_read
 *     步骤的 JSON 数组,供调度规划器解析;inc-429 残余1,详见分支内注释)
 *   - 记录所有请求到 stdout(便于 e2e 验证)
 *   - 健康检查 GET /health:返回 { status: "ok" }
 *
 * 用途:
 *   - E2E 测试"LLM 真回了" — 不用真 OpenAI API
 *   - CI 中无外网时也能跑 LLM 链路验证
 */

import { createServer } from 'node:http'

// 【inc-405】端口解析优先级: 命令行参数 > MOCK_LLM_PORT 环境变量 > 9999。
// 旧实现 env 优先于参数: e2e-ci.mjs 向 Playwright 子进程注入 MOCK_LLM_PORT=11434,
// spec 以 argv 显式起 9971/9972/9974/9975/9976 等自有 mock 时实际监听 11434
// (与 launcher 已占端口相撞 EADDRINUSE 即退, stdio ignore 无声), 轮询自己的端口恒超时
// → run 49454266332 ubuntu e2e 的 9 处「mock LLM server 未能在 xxxx 起来」同源。
// 显式参数永远比环境更具体(CLI 惯例), 集成测试(llm-mock-server.test.ts)与 e2e-ci
// launcher 均 argv/env 同值传入, 优先级调整对二者语义不变。
const port = parseInt(process.argv[2] || process.env.MOCK_LLM_PORT || '9999', 10)
let requestCount = 0

const server = createServer((req, res) => {
  const ts = new Date().toISOString()
  requestCount += 1

  // CORS 允许(测试期间前端可能跨域访问)
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')

  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    res.end()
    return
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', requestCount, uptime: process.uptime() }))
    return
  }

  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let body = ''
    req.on('data', (chunk) => { body += chunk.toString('utf-8') })
    req.on('end', () => {
      let payload
      try {
        payload = JSON.parse(body)
      } catch {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: { message: 'invalid JSON' } }))
        return
      }

      // 取出 user message,生成可验证的 echo 响应
      const userMsg = (payload.messages || []).find((m) => m.role === 'user')?.content || '';
      const hasToolResult = (payload.messages || []).some((m) => m.role === 'tool');

      /**
       * 【v4.9 /goal 判定请求】GoalRunner 每批结束后会调一次"目标达成判定"，
       * system prompt 里带固定标识「目标达成判定器」，要求回 {"done":bool,"reason":str}。
       *
       * e2e 要验证的是**多批推进会停**，所以这里让判定在第 N 次请求后返回 done:true。
       * 用 MOCK_GOAL_DONE_AFTER 控制（默认 1 = 第一批就达成，最省时间）。
       */
      const sysMsg = (payload.messages || []).find((m) => m.role === 'system')?.content || '';
      const isGoalVerdict = String(sysMsg).includes('目标达成判定器');
      if (isGoalVerdict) {
        const doneAfter = parseInt(process.env.MOCK_GOAL_DONE_AFTER || '1', 10)
        const verdictCount = (globalThis.__mockGoalVerdictCount = (globalThis.__mockGoalVerdictCount || 0) + 1)
        const done = verdictCount >= doneAfter
        const verdictBody = JSON.stringify({ done, reason: done ? 'MOCK_GOAL_DONE' : 'MOCK_GOAL_CONTINUE' })
        console.log(`[${ts}] POST /v1/chat/completions #${requestCount} GOAL_VERDICT #${verdictCount} -> done=${done}`)
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({
          id: `mock-chatcmpl-${requestCount}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: payload.model || 'mock-gpt',
          choices: [{ index: 0, message: { role: 'assistant', content: verdictBody }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }))
        return
      }

      /**
       * 【inc-429 残余1】确定性成功步骤链(e2e success 语义):
       * 指令含 magic marker [NW_E2E_SUCCESS] 时,返回可被 InstructionGenerator /
       * ScheduledTaskPlanner 直接解析的步骤 JSON 数组。步骤选 clipboard_read:
       * 无 params、无 resource,safe 权限模板 clipboard/read 放行,gateway 直达
       * clipboard.readText() —— 零 fs/网络依赖,任何 e2e 环境下都确定性成功。
       * marker 不命中时落入下方既有逻辑,行为一字不改(共享基础设施零回归)。
       */
      const wantsE2ESuccess = String(userMsg).includes('[NW_E2E_SUCCESS]');
      if (wantsE2ESuccess) {
        const stepsBody = JSON.stringify([
          { action: 'clipboard_read', params: {}, description: '读取剪贴板(e2e 成功语义验证)' },
        ]);
        console.log(`[${ts}] POST /v1/chat/completions #${requestCount} E2E_SUCCESS -> ${stepsBody}`);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          id: `mock-chatcmpl-${requestCount}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: payload.model || 'mock-gpt',
          choices: [{ index: 0, message: { role: 'assistant', content: stepsBody }, finish_reason: 'stop' }],
          usage: { prompt_tokens: String(userMsg).length, completion_tokens: stepsBody.length, total_tokens: String(userMsg).length + stepsBody.length },
        }));
        return;
      }

      const marker = `MOCK_LLM_OK_${requestCount}_${userMsg.length > 0 ? 'WITH_INPUT' : 'NO_INPUT'}`
      const responseContent = `${marker}: 收到 "${userMsg.slice(0, 50)}"`

      console.log(
        `[${ts}] POST /v1/chat/completions #${requestCount} model=${payload.model} userMsgLen=${userMsg.length} -> ${responseContent.slice(0, 80)}`,
      )

      // 【M4-Q 修】支持 SSE 流式。
      // 为什么必须:app 的聊天路径走 `streamChat`,而适配器**只解析 `data:` 行**
      // (openai-compatible.ts:「if (!trimmed.startsWith('data:')) continue」)。
      // mock 原来只回普通 JSON → 一行 data: 都解析不到 → **内容永远进不来**
      // (助手气泡只有时间戳)→ 依赖 mock 的 e2e 一直在假通过。
      // 【M4-S】工具调用模式:用户消息里带 __TOOL_CALL__ → 首轮回一个 tool_calls
      // (让 agent 真的去调工具),第二轮(带 tool 结果回来)再回正文。
      // 用途:端到端验「LLM → 工具调用 → 工具执行 → 观察落盘 → tracker 记录」
      // 这条链 —— 否则 mock 只会回文本,agent 的 tool loop 永远走不到。
      const wantsToolCall = !hasToolResult && String(userMsg).includes('__TOOL_CALL__');
      if (wantsToolCall) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        const toolArgs = JSON.stringify({ pattern: '**/*.md' });
        res.write(`data: ${JSON.stringify({
          id: `mock-chatcmpl-${requestCount}`,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: payload.model || 'mock-gpt',
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: `call_mock_${requestCount}`,
                type: 'function',
                function: { name: 'Glob', arguments: toolArgs },
              }],
            },
            finish_reason: null,
          }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id: `mock-chatcmpl-${requestCount}`,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: payload.model || 'mock-gpt',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (payload.stream === true) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        const chunks = responseContent.match(/.{1,24}/gs) ?? [responseContent];
        for (const c of chunks) {
          res.write(`data: ${JSON.stringify({
            id: `mock-chatcmpl-${requestCount}`,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: payload.model || 'mock-gpt',
            choices: [{ index: 0, delta: { content: c }, finish_reason: null }],
          })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({
          id: `mock-chatcmpl-${requestCount}`,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: payload.model || 'mock-gpt',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: userMsg.length, completion_tokens: responseContent.length, total_tokens: userMsg.length + responseContent.length },
        })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          id: `mock-chatcmpl-${requestCount}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: payload.model || 'mock-gpt',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: responseContent },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: userMsg.length, completion_tokens: responseContent.length, total_tokens: userMsg.length + responseContent.length },
        }),
      )
    })
    return
  }

  // 404
  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: { message: `not found: ${req.method} ${req.url}` } }))
})

server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-llm] listening on http://127.0.0.1:${port}`)
  console.log(`[mock-llm] POST /v1/chat/completions -> mock response`)
  console.log(`[mock-llm] GET /health -> ok`)
  console.log(`[mock-llm] press Ctrl+C to stop`)
})

// 优雅关闭
process.on('SIGINT', () => {
  console.log('\n[mock-llm] shutting down...')
  server.close(() => process.exit(0))
})

process.on('SIGTERM', () => {
  server.close(() => process.exit(0))
})
