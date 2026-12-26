// 验证 profile 的 cordis.patch.yml 能被 DSH 实际使用的 js-yaml 正确解析，且覆盖项语法正确。
// 仅用于本机已安装场景：路径可用 DSH_PROFILE_DIR / DSH_APP_MODULES 覆盖。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const profileDir = process.env.DSH_PROFILE_DIR
  || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'profiles', 'desktop')
const appModules = process.env.DSH_APP_MODULES
  || 'C:/Users/Administrator/AppData/Local/Programs/DeepSeek Harness/resources/app/dsh/node_modules'
const yamlUrl = pathToFileURL(path.join(appModules, 'js-yaml/dist/js-yaml.mjs')).href
const jsyaml = await import(yamlUrl)

const text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8')
// 与 DSH 一样使用 !!js 自定义类型（这里只做语法检查，不求值表达式）。
const jsType = new jsyaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (data) => ({ __js: data }) })
const schema = jsyaml.DEFAULT_SCHEMA.extend([jsType])
const doc = jsyaml.load(text, { schema })
if (!Array.isArray(doc)) throw new Error('patch is not a YAML array')
console.log('entries:', doc.length)
for (const e of doc) if (e.insert) console.log('insert ids:', e.insert.map((r) => r.id ?? JSON.stringify(r)).join(', '))
console.log('tail entries:')
for (const e of doc.slice(-3)) console.log(JSON.stringify(e))
const uiCua = doc.filter((e) => e.id === 'ui-cua')
console.log('ui-cua overrides:', uiCua.length, JSON.stringify(uiCua))
if (uiCua.length !== 1 || uiCua[0].config?.blockSystemInput !== false) {
  throw new Error('ui-cua override is missing or does not set blockSystemInput:false')
}
const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'))
console.log('bundles:', pkg.dsh.profile.bundles.join(', '))
console.log('dependencies[dsh-auto-approve]:', pkg.dependencies['dsh-auto-approve'])
if (!pkg.dsh.profile.bundles.includes('dsh-auto-approve')) throw new Error('dsh-auto-approve is not in dsh.profile.bundles')
// 插件行由插件自带的 bundle patch 插入（不是 profile 的用户 patch）；
// 这里用同一套 js-yaml 规则读取已装进 profile 的那份副本。
const bundlePatch = path.join(profileDir, 'node_modules', 'dsh-auto-approve', 'cordis.patch.yml')
if (!fs.existsSync(bundlePatch)) {
  console.error('未在该 profile 中发现已安装的 dsh-auto-approve（仅本机安装后才可运行此检查）：' + bundlePatch)
  process.exit(2)
}
const bundleDoc = jsyaml.load(fs.readFileSync(bundlePatch, 'utf8'), { schema })
const bundleRow = bundleDoc.some((e) => Array.isArray(e.insert) && e.insert.some((r) => r.id === 'dsh-auto-approve' && r.name === 'dsh-auto-approve'))
console.log('bundle patch inserts row dsh-auto-approve:', bundleRow)
if (!bundleRow) throw new Error('installed bundle patch does not insert dsh-auto-approve')
