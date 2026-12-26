/** Build a source-derived public dsh profile with a closed, copied ESM dependency graph; no install or application start. */
import { readFile, writeFile, mkdir, cp, readdir, unlink } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { createRequire, isBuiltin } from 'node:module'
import { createHash } from 'node:crypto'
import { projectionTsconfig } from './projection-source.mjs'
const renewal=process.argv.slice(2).join('')==='--renewal-field'
const alpha4=renewal||process.argv.slice(2).join('')==='--field-interaction-alpha4'
const fieldInteraction=alpha4||process.argv.slice(2).join('')==='--field-interaction'
const protectedWorld=fieldInteraction||process.argv.slice(2).join('')==='--protected-world', wiring=protectedWorld||process.argv.slice(2).join('')==='--first-use-wiring';if(process.argv.length>2&&!wiring)throw new Error('unknown build mode')
const project=resolve('.'),root=JSON.parse(await readFile('source.json','utf8')).dshRoot,require=createRequire(join(root,'package.json')),esbuild=require(require.resolve('esbuild',{paths:[join(root,'node_modules/.pnpm')]})),stage=resolve((() => {
  if (renewal) return '.build/phase69-desktop-candidate';
  if (alpha4) return '.build/field-interaction-alpha4-candidate';
  if (fieldInteraction) return '.build/field-interaction-candidate';
  if (protectedWorld) return '.build/protected-world-candidate';
  return wiring?'.build/first-use-wiring-candidate':'.build/source-replay-candidate';
})()),version=(() => {
  if (renewal) return '0.0.0-first-use.6-alpha4';
  if (alpha4) return '0.0.0-first-use.5-alpha4';
  if (fieldInteraction) return '0.0.0-first-use.4';
  if (protectedWorld) return '0.0.0-first-use.3';
  return wiring?'0.0.0-first-use.2':'0.0.0-first-use.1';
})()
const dshVersion=JSON.parse(await readFile(join(root,'apps/cli/package.json'),'utf8')).version
if(alpha4&&dshVersion!=='0.2.1-alpha.4')throw new Error('alpha.4 source version required')
await mkdir(join(stage,'runtime/node_modules'),{recursive:true})
const options={outdir:join(stage,'runtime/node_modules'),bundle:true,format:'esm',platform:'node',target:'node22',external:['koffi','ws'],tsconfig:await projectionTsconfig(project,root),absWorkingDir:root,metafile:true,legalComments:'linked',plugins:[{name:'guarded-dsh-entry',setup(build){build.onLoad({filter:/session-persistence-jsonl[\\/]src[\\/]migration-verifier\.ts$/},async({path})=>{const text=await readFile(path,'utf8');if(!text.includes("new URL('./worker.cjs', import.meta.url)"))throw new Error('worker entry changed');return{contents:text.replace("new URL('./worker.cjs', import.meta.url)","new URL('./worker.mjs', import.meta.url)"),loader:'ts'}});build.onLoad({filter:/llm[\\/]llm[\\/]src[\\/]attribution\.ts$/},async({path})=>{const text=await readFile(path,'utf8');const metadata=JSON.parse(await readFile(join(root,'packages/llm/llm/package.json'),'utf8'));const needle="createRequire(import.meta.url)('../package.json')";if(!text.includes(needle))throw new Error('attribution version source changed');return{contents:text.replace(needle,JSON.stringify({version:metadata.version})),loader:'ts'}});build.onLoad({filter:/apps[\\/]cli[\\/]src[\\/]bin\.ts$/},async({path})=>{const text=await readFile(path,'utf8');const needle='if (import.meta.main) {\n  await runCli()\n}';if(!text.includes(needle))throw new Error('source dsh entry changed');return{contents:text.replace(needle,''),loader:'ts'}})}}],banner:{js:"import { createRequire as __replayRequire } from 'node:module'; const require=__replayRequire(import.meta.url);"}}
const builds=await Promise.all([esbuild.build({...options,entryPoints:{'@deepseek-ai/dsh/lib/bin':resolve('replay-profile/src/dsh-entry.ts')}}),esbuild.build({...options,entryPoints:{'@local/dsh-harmony-replay/lib/index':resolve('replay-profile/src/index.ts')}}),esbuild.build({...options,entryPoints:[join(root,'packages/session/session-persistence-jsonl/src/worker.ts')],outdir:undefined,outfile:join(stage,'runtime/node_modules/@local/dsh-harmony-replay/lib/worker.mjs'),format:'esm'})])
const result={metafile:{inputs:Object.assign({},...builds.map(x=>x.metafile.inputs)),outputs:Object.assign({},...builds.map(x=>x.metafile.outputs))}}
for(const output of Object.values(result.metafile.outputs))for(const imported of output.imports??[])if(imported.external&&!isBuiltin(imported.path)&&!['koffi','ws'].includes(imported.path))throw new Error('Unclosed runtime dependency '+imported.path)
await writeFile(join(stage,'runtime/package.json'),JSON.stringify({private:true,type:'module'})+'\n')
await writeFile(join(stage,'runtime/node_modules/@deepseek-ai/dsh/package.json'),JSON.stringify({name:'@deepseek-ai/dsh',version:dshVersion,type:'module',main:'lib/bin.js',dependencies:{'@local/dsh-harmony-replay':version}},null,2)+'\n')
const app=join(stage,'runtime/node_modules/@local/dsh-harmony-replay');await mkdir(join(app,'assets'),{recursive:true})
try { await unlink(join(app,'lib/worker.cjs')) } catch (error) { if (error.code !== 'ENOENT') throw error }
await writeFile(join(app,'package.json'),JSON.stringify({name:'@local/dsh-harmony-replay',version,type:'module',main:'lib/index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}},dependencies:{}},null,2)+'\n')
await writeFile(join(app,'cordis.patch.yml'),"- insert:\n    - id: fixed-harmony-mobile-replay\n      name: '@local/dsh-harmony-replay'\n")
await cp(join(root,'packages/test-support/llm-replay/tests/fixtures/offline-four.v4.jsonl'),join(app,'assets/offline-four.v4.jsonl'));await cp('integration/cordis.yml',join(app,'assets/cordis.yml'));await cp('replay-profile/launch.mjs',join(stage,'launch.mjs'));await cp(join(root,'LICENSE'),join(stage,'LICENSE'))
if(fieldInteraction){const {packageFieldBrowserAssets}=await import('./field-browser-assets.mjs');await packageFieldBrowserAssets(stage,(() => {
  if (renewal) return 'evidence/phase69-core-build.json';
  return alpha4?'evidence/phase63-core-build-verified.json':'evidence/phase42-core-build.json';
})())}
if(wiring)for(const name of ['field-launch.mjs','field.disabled.json','field.enabled.example.json','FIELD.md'])await cp(join(project,'replay-profile',name),join(stage,name))
if(process.platform!=='win32'||process.arch!=='x64')throw new Error('This first candidate targets the measured Windows x64 host only')
const nativePackages=[],seen=new Set()
async function copyRuntime(name,owner){if(seen.has(name))return;seen.add(name);const lookup=createRequire(join(owner,'package.json'));let directory=dirname(lookup.resolve(name));let metadata;while(true){try{const parsed=JSON.parse(await readFile(join(directory,'package.json'),'utf8'));if(parsed.name===name){metadata=parsed;break}}catch(error){if(error.code!=='ENOENT')throw error}const parent=dirname(directory);if(parent===directory)throw new Error('runtime package metadata missing');directory=parent}const target=join(stage,'runtime/node_modules',name);await mkdir(target,{recursive:true});for(const entry of await readdir(directory,{withFileTypes:true})){if(entry.name==='node_modules'||entry.name.startsWith('.'))continue;await cp(join(directory,entry.name),join(target,entry.name),{recursive:true,dereference:true})}nativePackages.push({name,version:metadata.version});for(const dependency of Object.keys(metadata.dependencies??{}))await copyRuntime(dependency,directory);for(const dependency of Object.keys(metadata.optionalDependencies??{}))if(dependency.includes('-win32-x64'))await copyRuntime(dependency,directory)}
await copyRuntime('node-addon-require-builtin',join(root,'packages/boot/app-boot'))
await copyRuntime('koffi',join(root,'packages/session/session-persistence-jsonl'))
await copyRuntime('ws',join(root,'node_modules/.pnpm/ws@8.21.3/node_modules/ws'))
const nativeVersion=name=>nativePackages.find(item=>item.name===name).version
const cliManifest=join(stage,'runtime/node_modules/@deepseek-ai/dsh/package.json'),cli=JSON.parse(await readFile(cliManifest,'utf8'));Object.assign(cli.dependencies,{'node-addon-require-builtin':nativeVersion('node-addon-require-builtin'),koffi:nativeVersion('koffi'),ws:nativeVersion('ws')});await writeFile(cliManifest,JSON.stringify(cli,null,2)+'\n')
const appManifest=join(app,'package.json'),application=JSON.parse(await readFile(appManifest,'utf8'));application.dependencies={koffi:nativeVersion('koffi'),ws:nativeVersion('ws')};await writeFile(appManifest,JSON.stringify(application,null,2)+'\n')
const inputs=[];for(const path of Object.keys(result.metafile.inputs)){const full=resolve(root,path);inputs.push({path:full,sha256:createHash('sha256').update(await readFile(full)).digest('hex')})}
await writeFile(join(stage,'build-info.json'),JSON.stringify({schema:'harmony-replay-profile-build/1',version,dshVersion,sourceInputs:inputs,bundledEsmExternalPackages:["koffi","ws"],copiedRuntimePackages:nativePackages,target:{platform:process.platform,arch:process.arch},packagingChanges:['guarded public dsh invocation','source worker emitted as ESM and explicit asset URL','LLM attribution retains owning package version','interactive first-use field entry; disabled/noTTY refuses before credentials/providers/network'],fixedReplayCalls:4,realProviders:0,uploadsAllowed:false,network:'default inert; synthetic tests loopback; field WSS requires explicit local confirmation',userDesktopChanged:false},null,2)+'\n')
console.log(JSON.stringify({candidate:stage,sourceInputs:inputs.length,bundledEsmExternalPackages:2,copiedRuntimePackages:nativePackages.length,publicEntry:'dsh --profile harmony-mobile-replay'}))
