import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync} from 'node:fs';
import {basename,extname,join} from 'node:path';
import {parseArgs} from 'node:util';

const args=process.argv.slice(2);
const {values:{base,list}}=parseArgs({args:args[0]==='--'?args.slice(1):args,options:{base:{type:'string',default:'HEAD'},list:{type:'boolean'}}});
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'});
const tree=git('rev-parse','--verify','--end-of-options',`${base}^{tree}`).trim();
const files=new Set([...git('diff','--no-ext-diff','--no-renames','--name-only','-z',tree,'--').split('\0'),
  ...git('ls-files','--others','--exclude-standard','-z').split('\0')].filter(Boolean));
const suites=readdirSync('tests',{withFileTypes:true}).filter(e=>e.isFile()&&/^[^.].*\.test\.(?:ts|m?js)$/.test(e.name)).map(e=>'tests/'+e.name);
const desk=JSON.parse(readFileSync('package.json','utf8')).scripts['test:desk'].split(' ').filter(name=>name.startsWith('tests/'));
const sources=new Map(suites.map(test=>[test,readFileSync(test,'utf8')]));
const selected=new Set();
for(const file of files){
  if(suites.includes(file)){selected.add(file);continue;}
  if(!/\.(?:m?js|ts|css|html|rs|ps1)$/.test(file))continue;
  const stem=basename(file,extname(file));
  const ref=file.replace(/^tests\//,'./');
  const related=suites.filter(test=>test.startsWith(`tests/${stem}.test.`)||sources.get(test).includes(file)||sources.get(test).includes(ref));
  if(file.startsWith('desk/')||/^scripts\/(?:craft-exec|desk|pilot|ledger|native|hosts|routines|notes|trace|config)\.mjs$/.test(file))related.push(...desk);
  if(file.startsWith('desktop/')||file==='scripts/install-desktop-shortcut.ps1')related.push('tests/tauri-desktop-contract.test.ts');
  if(!related.length)throw Error(`No related tests for ${file}. Add a named test or a mapping.`);
  for(const test of related){
    if(!suites.includes(test))throw Error(`Missing test: ${test}`);
    selected.add(test);
  }
}
if(!selected.size)throw Error('No related tests. Check the working tree or specify --base <ref>.');
const tests=[...selected].sort();
console.log(tests.join('\n'));
if(!list){
  mkdirSync('coverage',{recursive:true});
  const report=join(mkdtempSync(join('coverage','desk-')),'lcov.info');
  // Node's default excludes test-*.mjs everywhere, including this runner.
  const run=spawnSync(process.execPath,['--experimental-strip-types','--test','--test-concurrency=2','--experimental-test-coverage','--test-coverage-exclude=tests/**',
    '--test-reporter=spec','--test-reporter-destination=stdout','--test-reporter=lcov',`--test-reporter-destination=${report}`,...tests],{stdio:'inherit'});
  if(run.error)throw run.error;
  process.exitCode=run.status??1;
  if(!process.exitCode)console.log(`Related tests only. Check Git diff coverage separately: ${report}`);
}
