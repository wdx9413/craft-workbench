import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const desktopRoot=fileURLToPath(new URL('../',import.meta.url));
const DEFAULT_IDENTITY='Craft Workbench Local';

function findIdentity(preferred){
  try{
    const out=execFileSync('security',['find-identity','-p','codesigning'],{encoding:'utf8'});
    const escaped=preferred.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const re=new RegExp(`([0-9A-F]{40})\\s+"${escaped}"`,'i');
    const match=re.exec(out);
    return match?match[1]:'';
  }catch{
    return '';
  }
}

export function signLocalMacos({
  appPath=join(desktopRoot,'src-tauri','target','release','bundle','macos','Craft Workbench.app'),
  identityName=process.env.CRAFT_SIGNING_IDENTITY||process.env.APPLE_SIGNING_IDENTITY||DEFAULT_IDENTITY
}={}){
  if(process.platform!=='darwin')return {signed:false,reason:'non_macos'};
  if(process.env.GITHUB_ACTIONS==='true'&&!process.env.CRAFT_SIGNING_IDENTITY)return {signed:false,reason:'ci_skip'};
  if(!existsSync(appPath))return {signed:false,reason:'bundle_missing'};
  const hash=findIdentity(identityName);
  if(!hash)return {signed:false,reason:'identity_not_found'};

  const nodeBin=join(appPath,'Contents','Resources','app','node');
  if(existsSync(nodeBin)){
    execFileSync('codesign',['--force','--sign',hash,'--identifier','dev.craft.workbench.node',nodeBin],{stdio:'inherit'});
  }
  execFileSync('codesign',['--force','--deep','--sign',hash,'--identifier','dev.craft.workbench',appPath],{stdio:'inherit'});
  return {signed:true,identity:identityName,hash,appPath};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const res=signLocalMacos();
  if(res.signed)console.log(`Signed ${res.appPath} with "${res.identity}" (${res.hash})`);
  else console.log(`Skipped local macOS signing (${res.reason})`);
}
