import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Use the shipped controls and event handlers. The fixture models events and text, not browser layout.
class Control extends EventTarget {
  value='';textContent='';className='';children=[];dataset={};style={};isConnected=true;
  classList={toggle(){},add(){},remove(){}};
  setAttribute(key,value){this[key]=value;}
  get selectedIndex(){return this.children.findIndex(option=>option.value===this.value);}
  append(...nodes){for(const node of nodes){node.parentElement=this;this.children.push(node);}}
  replaceChildren(...nodes){this.children=[];this.textContent='';this.append(...nodes);}
  prepend(node){this.children.unshift(node);node.parentElement=this;}
  before(node){const list=this.parentElement.children;list.splice(list.indexOf(this),0,node);node.parentElement=this.parentElement;}
  remove(){this.parentElement.children=this.parentElement.children.filter(node=>node!==this);}
  replaceWith(node){this.before(node);this.remove();}
  querySelector(selector){return this.children.find(node=>node.className.split(' ').includes(selector.slice(1)))||this.children.map(node=>node.querySelector(selector)).find(Boolean);}
  click(){if(!this.disabled)return this.onclick();}
  showModal(){this.open=true;}
  close(){this.open=false;}
  focus(){}
}
export function controls(t,respond){
  const html=readFileSync(new URL('../desk/index.html',import.meta.url),'utf8');
  const ui={};
  for(const [,tag,id] of html.matchAll(/<([^>]*\bid="([^"]+)"[^>]*)>/g))ui[id]=Object.assign(new Control(),{hidden:/\bhidden\b/.test(tag)});
  ui.tabs=Array.from(html.matchAll(/data-settings-tab="([^"]+)"/g),match=>Object.assign(new Control(),{dataset:{settingsTab:match[1]}}));
  const document=Object.assign(new EventTarget(),{getElementById:id=>ui[id],querySelectorAll:key=>key==='[data-settings-tab]'?ui.tabs:[],querySelector:()=>null,
    createTextNode:text=>Object.assign(new Control(),{textContent:text}),createElement:()=>new Control(),createElementNS:()=>new Control(),hasFocus:()=>true});
  const window=Object.assign(new EventTarget(),{innerHeight:768,localStorage:{getItem:()=>null,setItem(){}},
    getSelection:()=>({selectAllChildren:node=>{ui.selection=node.textContent;}})});
  const globals={document,window,navigator:{platform:'Win32',language:'zh-CN'},location:{hash:''},sessionStorage:{getItem:()=>''},requestAnimationFrame:fn=>fn(),
    Option:class extends Control{constructor(text,value){super();this.textContent=text;this.value=value;}}};
  for(const [name,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
  }
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(globalThis,'fetch',async(url,{body,signal})=>{
    assert.equal(url,'/desk');assert.ok(signal instanceof AbortSignal);
    const reply=await respond(JSON.parse(body));
    return Response.json(reply,{status:reply.errorCode?409:200});
  });
  return ui;
}
