import {copyFile,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../',import.meta.url));
async function prepareSidecar(){
  // Both the launcher and the native bundles use the visible Workbench mark.
  const cli=createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
  execFileSync(process.execPath,[cli,'icon',join(root,'desk','icon.svg'),'--output',join(root,'dist','icons')]);
  const dest=join(root,'dist','runtime','app');
  // CI may build the arm64 app on an Intel host. Never ship the host's x64 Node.
  const cross=process.platform==='darwin' && process.arch==='x64' &&
    process.env.GITHUB_ACTIONS==='true' && process.env.CRAFT_MAC_ARM_NODE;
  const binary=cross || process.execPath;
  if(cross)execFileSync('lipo',[binary,'-verify_arch','arm64']);
  if(process.platform==='darwin' && /\/(?:opt\/homebrew|usr\/local)\//.test(execFileSync('otool',['-L',binary],{encoding:'utf8'}).split('\n').slice(1).join('\n'))){
    throw Error('请使用不依赖 Homebrew 动态库的官方 Node 构建');
  }
  await rm(dest,{recursive:true,force:true});
  await stageRuntime(dest,binary);
}

export async function stageRuntime(dest,binary){
  await mkdir(join(dest,'scripts'),{recursive:true});
  await mkdir(join(dest,'desk'),{recursive:true});
  await copyFile(join(root,'desk','work.js'),join(dest,'desk','work.js'));
  await copyFile(binary,join(dest,process.platform==='win32'?'node.exe':'node'));
  for(const file of ['desk','desktop','pilot','native','ledger','hosts','notes','config','trace','routines','craft-exec']){
    await copyFile(join(root,'scripts',file+'.mjs'),join(dest,'scripts',file+'.mjs'));
  }
}
if(import.meta.main ?? (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url))await prepareSidecar();
