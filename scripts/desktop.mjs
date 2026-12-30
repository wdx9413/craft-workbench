import {start} from './desk.mjs';
const desk=await start([],{desktop:true,persistent:true,deferWorkspaceRestore:true});
process.stdin.once('end',desk.close);
process.stdin.resume();
