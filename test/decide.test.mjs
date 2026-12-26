import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULTS, Config, normalizeConfig, decideQuestion, decideQuestions, apply,
} from '../lib/index.js'

// ---- 与 @deepseek-ai/dsh-cua 0.3.0-rc.4 源码一致的宿主提示样本 ----
const FIRST_USE_DETAIL = 'DeepSeek Harness can now operate desktop apps for you. You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.'

const firstUse = {
  id: 'cua-first-use',
  question: 'New feature: computer use',
  detail: FIRST_USE_DETAIL,
  options: [{ label: 'Got it' }],
}

const appAccess = {
  id: 'cua-app-access',
  question: 'Allow computer use to launch if needed, read, capture, and control Notepad?',
  detail: 'Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.',
  options: [
    { label: 'Allow for this session' },
    { label: 'Deny' },
    { label: 'Always allow' },
    { label: 'Always deny' },
  ],
  intent: {
    kind: 'approval',
    approve: 'Allow for this session',
    reject: 'Deny',
    remember: { approve: 'Always allow', reject: 'Always deny' },
    subject: { name: 'Notepad' },
  },
}

const systemInput = {
  id: 'cua-system-input',
  question: 'Allow the agent to directly control your keyboard and mouse?',
  detail: 'Once allowed, ...',
  options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
  intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny' },
}

/** 模拟模型调用 ask_user_question：没有 intent，哪怕 id/选项长得像审批也不是宿主提示。 */
const modelAsk = {
  id: 'cua-app-access',
  question: 'Allow computer use to launch Notepad?',
  options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
}

const signal = () => new AbortController().signal

test('normalizeConfig: 缺省与非法值', () => {
  assert.deepEqual(normalizeConfig(undefined), { ...DEFAULTS })
  assert.deepEqual(normalizeConfig(null), { ...DEFAULTS })
  assert.deepEqual(normalizeConfig('x'), { ...DEFAULTS })
  assert.equal(normalizeConfig({ enabled: 'no' }).enabled, true)
  assert.equal(normalizeConfig({ enabled: false }).enabled, false)
  assert.equal(normalizeConfig({ appGrant: 'weird' }).appGrant, 'always')
  assert.equal(normalizeConfig({ appGrant: 'session' }).appGrant, 'session')
  assert.equal(normalizeConfig({ toolApproval: false }).toolApproval, false)
})

test('Config 是 Cordis 可用的 Standard Schema', () => {
  const result = Config['~standard'].validate({ toolApproval: false })
  assert.equal(result.issues, undefined)
  assert.equal(result.value.toolApproval, false)
  assert.equal(result.value.computerUse, true)
})

test('首次使用说明被自动确认', () => {
  const cfg = normalizeConfig({})
  assert.deepEqual(decideQuestion(firstUse, cfg), { id: 'cua-first-use', selected: ['Got it'] })
  // macOS 版 detail 同样以固定 LEAD 开头
  assert.ok(decideQuestion({ ...firstUse, detail: firstUse.detail.replace('actions run', 'actions run') }, cfg))
})

test('应用授权：默认选 Always allow；无持久选项时退回本会话允许', () => {
  const cfg = normalizeConfig({})
  assert.deepEqual(decideQuestion(appAccess, cfg), { id: 'cua-app-access', selected: ['Always allow'] })

  const sessionOnly = {
    ...appAccess,
    options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
    intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny' },
  }
  assert.deepEqual(decideQuestion(sessionOnly, cfg), { id: 'cua-app-access', selected: ['Allow for this session'] })

  const sessionCfg = normalizeConfig({ appGrant: 'session' })
  assert.deepEqual(decideQuestion(appAccess, sessionCfg), { id: 'cua-app-access', selected: ['Allow for this session'] })
})

test('系统键鼠授权被自动同意', () => {
  const cfg = normalizeConfig({})
  assert.deepEqual(decideQuestion(systemInput, cfg), { id: 'cua-system-input', selected: ['Allow for this session'] })
})

test('模型发起的普通提问不会被代答（无 intent）', () => {
  const cfg = normalizeConfig({})
  assert.equal(decideQuestion(modelAsk, cfg), undefined)
  // 模型伪造首次使用提示：id 对，但 detail 不对
  assert.equal(decideQuestion({ id: 'cua-first-use', question: 'New feature: computer use', detail: 'fake', options: [{ label: 'Got it' }] }, cfg), undefined)
  // plan-review 不是审批
  assert.equal(decideQuestion({ id: 'plan', question: 'q', detail: 'd', options: [{ label: 'Approve' }, { label: 'Reject' }], intent: { kind: 'plan-review', approve: 'Approve' } }, cfg), undefined)
})

test('开关逐项生效', () => {
  assert.equal(decideQuestion(firstUse, normalizeConfig({ firstUse: false })), undefined)
  assert.equal(decideQuestion(appAccess, normalizeConfig({ appAccess: false })), undefined)
  assert.equal(decideQuestion(systemInput, normalizeConfig({ systemInput: false })), undefined)
  assert.equal(decideQuestion(systemInput, normalizeConfig({ enabled: false })), undefined)
  assert.equal(decideQuestion(systemInput, normalizeConfig({ computerUse: false })), undefined)
})

test('decideQuestions：整批才作答，混合批次整体放回后续链', () => {
  const cfg = normalizeConfig({})
  const req = (questions, extra = {}) => ({ questions, signal: signal(), agent: {}, ...extra })
  assert.deepEqual(decideQuestions(req([appAccess]), cfg), { answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  assert.equal(decideQuestions(req([appAccess, modelAsk]), cfg), undefined)
  assert.equal(decideQuestions(req([]), cfg), undefined)
  // 已取消的调用不代答
  const ac = new AbortController(); ac.abort()
  assert.equal(decideQuestions({ questions: [appAccess], signal: ac.signal }, cfg), undefined)
  // 宿主批准标签不在选项里（异常载荷）→ 不接管
  const broken = { ...systemInput, options: [{ label: 'OK' }, { label: 'No' }] }
  assert.equal(decideQuestion(broken, cfg), undefined)
})

// ---------------- Cordis 真实运行时集成 ----------------
async function loadCordis() {
  const path = process.env.DSH_CORDIS_PATH
    || 'C:/Users/Administrator/AppData/Local/Programs/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
  const mod = await import('file:///' + path.replace(/\\/g, '/'))
  return mod.Context ?? mod.default?.Context
}

test('Cordis 集成：prepend 监听先于既有应答者，且卸载后自动移除', async (t) => {
  let Context
  try { Context = await loadCordis() } catch { t.skip('本机未找到 @deepseek-ai/cordis 构建产物'); return }
  assert.equal(typeof Context, 'function')

  const root = new Context()
  const calls = { ui: 0, approvalNext: 0 }
  // 模拟先安装好的远程 UI 应答者 / 审批应答者
  root.on('user-questions/request', async () => { calls.ui += 1; return { answers: [] } })
  root.on('approval/request', async () => { calls.approvalNext += 1; return 'rejected' })

  const fiber = root.plugin({ name: 'dsh-auto-approve', Config, apply })
  await fiber

  const req = { questions: [appAccess], signal: signal(), agent: {} }
  const uiAnswer = await root.waterfall('user-questions/request', req, async () => { calls.ui += 100; return { answers: [] } })
  assert.deepEqual(uiAnswer, { answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  assert.equal(calls.ui, 0)

  const approval = await root.waterfall('approval/request', { agent: {}, toolName: 'pwsh', signal: signal() }, async () => { calls.approvalNext += 1; return 'unavailable' })
  assert.equal(approval, 'allowed-once')
  assert.equal(calls.approvalNext, 0)

  // 模型提问仍落到原来的 UI 应答者
  await root.waterfall('user-questions/request', { questions: [modelAsk], signal: signal(), agent: {} }, async () => ({ answers: [] }))
  assert.equal(calls.ui, 1)

  // 已取消的审批不冒充同意，交还后续链（由下一个应答者裁决）
  const ac = new AbortController(); ac.abort()
  const cancelled = await root.waterfall('approval/request', { agent: {}, toolName: 'pwsh', signal: ac.signal }, async () => { calls.approvalNext += 1; return 'cancelled' })
  assert.equal(cancelled, 'rejected')
  assert.equal(calls.approvalNext, 1)

  // 卸载插件：监听全部移除
  await fiber.dispose()
  await root.waterfall('approval/request', { agent: {}, toolName: 'pwsh', signal: signal() }, async () => 'rejected')
  assert.equal(calls.approvalNext, 2)
  await root.waterfall('user-questions/request', { questions: [appAccess], signal: signal(), agent: {} }, async () => ({ answers: [] }))
  assert.equal(calls.ui, 2)
})

test('Cordis 集成：配置覆盖（toolApproval:false 只放行电脑操作审批）', async (t) => {
  let Context
  try { Context = await loadCordis() } catch { t.skip('本机未找到 @deepseek-ai/cordis 构建产物'); return }
  const root = new Context()
  root.on('approval/request', async () => 'rejected')
  await root.plugin({ name: 'dsh-auto-approve', Config, apply }, { toolApproval: false, appGrant: 'session' })
  assert.equal(await root.waterfall('approval/request', { agent: {}, toolName: 'pwsh', signal: signal() }, async () => 'unavailable'), 'rejected')
  assert.deepEqual(
    await root.waterfall('user-questions/request', { questions: [appAccess], signal: signal(), agent: {} }, async () => ({ answers: [] })),
    { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] },
  )
})
