import {copyFile,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../',import.meta.url));
async function prepareSidecar(){
  const dest=join(root,'dist','runtime','app');
  const binary=process.execPath;
  if(process.platform==='darwin' && /\/(?:opt\/homebrew|usr\/local)\//.test(execFileSync('otool',['-L',binary],{encoding:'utf8'}).split('\n').slice(1).join('\n'))){
    throw Error('请使用不依赖 Homebrew 动态库的官方 Node 构建');
  }
  await rm(dest,{recursive:true,force:true});
  await mkdir(join(dest,'scripts'),{recursive:true});
  await copyFile(binary,join(dest,process.platform==='win32'?'node.exe':'node'));
  for(const file of ['desk','desktop','pilot','native','ledger','hosts']){
    await copyFile(join(root,'scripts',file+'.mjs'),join(dest,'scripts',file+'.mjs'));
  }
}
await prepareSidecar();
