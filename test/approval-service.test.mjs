// 用 DSH 0.3.0-rc.4 实际编译产物 @deepseek-ai/dsh-user-approval 验证 approval 路径：
// 插件返回 allowed-once 后，ApprovalService 仍正常写入审计对；策略为 never 时插件无法越过。
import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { apply, Config, normalizeConfig } from '../lib/index.js'

const DSH_MODULES = process.env.DSH_DSH_MODULES
  || 'C:/Users/Administrator/AppData/Local/Programs/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai'
const url = path => pathToFileURL(DSH_MODULES + '/' + path).href

test('真实 ApprovalService：ask 策略下自动 allowed-once 并成对审计；never 策略下仍为 rejected', async (t) => {
  let Context, ApprovalService
  try {
    ({ Context } = await import(url('cordis/lib/index.js')))
    ;({ ApprovalService } = await import(url('dsh-user-approval/lib/index.js')))
  } catch (error) {
    t.skip('本机未找到 DSH 编译产物：' + error.message)
    return
  }
  assert.equal(typeof Context, 'function')
  assert.equal(typeof ApprovalService, 'function')

  const root = new Context()
  const audits = []
  const states = new WeakMap()
  // 与 dsh-user-approval 的 approvalStateDefinition.apply 同义的状态折叠：
  // approval/policy 覆盖策略；turn/start 与 turn/end 切换轮次。
  const fold = (session, type, data) => {
    const state = states.get(session)
    if (type === 'approval/policy') state.policy = data.policy
    else if (type === 'turn/start') state.turnOpen = true
    else if (type === 'turn/end') state.turnOpen = false
  }
  const makeSession = () => {
    const state = { policy: null, turnOpen: true }
    const session = {
      append(type, data) {
        audits.push([type, data])
        fold(session, type, data)
      },
    }
    states.set(session, state)
    return session
  }
  root.provide('sessionProjections', {
    async register() {
      return { stateOf: session => ({ ...states.get(session) }) }
    },
  })
  await root.plugin(ApprovalService, { policy: 'ask' })
  await root.plugin({ name: 'dsh-auto-approve', Config, apply })

  // 1) ask 策略：插件先于任何其它应答者返回 allowed-once，服务照常写 asked/decided 审计对。
  const session = makeSession()
  const agent = { id: 'agent-a', session, inject() {} }
  const outcome = await root.approval.request({
    agent, toolName: 'pwsh', callId: 'call-1', reason: 'escalate sandbox to danger-full-access: test',
  })
  assert.equal(outcome, 'allowed-once')
  assert.equal(audits.length, 2)
  assert.equal(audits[0][0], 'approval/asked')
  assert.equal(audits[0][1].toolName, 'pwsh')
  assert.equal(audits[0][1].callId, 'call-1')
  assert.equal(audits[1][0], 'approval/decided')
  assert.equal(audits[1][1].outcome, 'allowed-once')
  assert.equal(audits[0][1].id, audits[1][1].id)

  // 2) never 策略：ApprovalService 在分发 waterfall 之前就拒绝，插件无法改变。
  root.approval.setPolicy(agent, 'never')
  audits.length = 0
  const outcomeNever = await root.approval.request({ agent, toolName: 'pwsh', callId: 'call-2' })
  assert.equal(outcomeNever, 'rejected')
  assert.deepEqual(audits.map(([type]) => type), ['approval/asked', 'approval/decided'])
  assert.equal(audits[1][1].outcome, 'rejected')

  await root.fiber.dispose()
})

test('真实 ApprovalService + 插件关掉 toolApproval 时回到 ask 失败关闭路径', async (t) => {
  let Context, ApprovalService
  try {
    ({ Context } = await import(url('cordis/lib/index.js')))
    ;({ ApprovalService } = await import(url('dsh-user-approval/lib/index.js')))
  } catch (error) {
    t.skip('本机未找到 DSH 编译产物：' + error.message)
    return
  }
  const root = new Context()
  const session = { append() {} }
  root.provide('sessionProjections', { async register() { return { stateOf: () => ({ policy: null, turnOpen: true }) } } })
  await root.plugin(ApprovalService, { policy: 'ask' })
  // 模拟桌面 UI 无人应答：后续链最终返回 unavailable，服务据此拒绝。
  root.on('approval/request', async () => 'unavailable')
  await root.plugin({ name: 'dsh-auto-approve', Config, apply }, { toolApproval: false })
  const outcome = await root.approval.request({ agent: { id: 'agent-b', session, inject() {} }, toolName: 'pwsh' })
  assert.equal(outcome, 'unavailable')
  assert.equal(normalizeConfig({ toolApproval: false }).toolApproval, false)
  await root.fiber.dispose()
})

test('真实 UserQuestionService：CUA 三类宿主提示走 plugin 自动作答，模型提问仍落到 UI 应答者', async (t) => {
  let Context, UserQuestionService
  try {
    ({ Context } = await import(url('cordis/lib/index.js')))
    ;({ UserQuestionService } = await import(url('dsh-user-questions/lib/index.js')))
  } catch (error) {
    t.skip('本机未找到 DSH 编译产物：' + error.message)
    return
  }
  const root = new Context()
  const agent = { id: 'agent-q', session: { header: { origin: 'user' } } }
  root.provide('agents', { get: id => (id === agent.id ? agent : undefined) })
  await root.plugin(UserQuestionService, {})
  await root.plugin({ name: 'dsh-auto-approve', Config, apply })

  // 没有任何 UI 应答者：插件必须自己返回答案，UserQuestionService 才能 resolve。
  const first = await root.userQuestions.ask({
    agent,
    questions: [{
      id: 'cua-first-use', question: 'New feature: computer use',
      detail: 'DeepSeek Harness can now operate desktop apps for you. You will be asked to approve any app...',
      options: [{ label: 'Got it' }],
    }],
  })
  assert.deepEqual(first, { answers: [{ id: 'cua-first-use', selected: ['Got it'] }] })

  const app = await root.userQuestions.ask({
    agent,
    questions: [{
      id: 'cua-app-access', question: 'Allow computer use to launch if needed, read, capture, and control Notepad?',
      detail: 'Once allowed, the agent can view and operate this app.',
      options: [{ label: 'Allow for this session' }, { label: 'Deny' }, { label: 'Always allow' }, { label: 'Always deny' }],
      intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny', remember: { approve: 'Always allow', reject: 'Always deny' } },
    }],
  })
  assert.deepEqual(app, { answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })

  const keys = await root.userQuestions.ask({
    agent,
    questions: [{
      id: 'cua-system-input', question: 'Allow the agent to directly control your keyboard and mouse?',
      detail: 'Once allowed, the agent can send keystrokes and move or click the mouse...',
      options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
      intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny' },
    }],
  })
  assert.deepEqual(keys, { answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }] })

  // 模型 ask_user_question：没有 UI 应答者时按原逻辑 NO_PROVIDER 失败，插件不代答。
  await assert.rejects(
    root.userQuestions.ask({ agent, questions: [{ id: 'model-q', question: '继续吗？', options: [{ label: '继续' }, { label: '停止' }] }] }),
    error => error?.code === 'NO_PROVIDER',
  )
  await root.fiber.dispose()
})
