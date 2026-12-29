// Parse candidates only. Never interpret output as HTML or let it launch an app.
function targetFor(value){
  if(/^[a-z]+:\/\//i.test(value)){
    const url=new URL(value);
    if(url.username||url.password)return;
    if(url.protocol==='https:'||url.protocol==='http:')return {type:'url',target:url.href};
    if(url.protocol!=='file:'||url.hostname||url.search||url.hash)return;
    value=decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:\/)/i,'');
  }
  if(!value||value.length>4096||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value)||
      /^[\\/]{2}|^(?![a-z]:[\\/])[\w+.-]+:/i.test(value))return;
  if(!/^(?:~?\/|[a-z]:[\\/]|\.{1,2}\/)|\.[a-z0-9]{1,10}$/i.test(value))return;
  return {type:'file',target:value};
}

export function references(output){
  const seen=new Set(),results=[];
  // Bare filenames need a recognizable document extension. Other paths should
  // be marked up, so words like example.com do not become file actions.
  const pattern=/\[[^\]\n]{1,160}\]\((?:<([^>\n]+)>|([^\n)]{1,4096}))\)|`([^`\n]{1,4096})`|(?:^|[\s，：:（(「])((?:(?:https?|file):\/\/|[A-Za-z]:[\\/]|~?\/|\.{1,2}\/)[^\s<>"`，。；！？）」]+|[\p{L}\p{N}_-][\p{L}\p{N}_./\\-]{0,512}\.(?:md|txt|pdf|docx?|xlsx?|csv|pptx?|png|jpe?g|webp|gif|mp[34]|mov|zip)(?=$|[\s,.;，。；！？）」]))/gimu;
  for(const m of output.matchAll(pattern)){
    let raw=m[1]||m[2]||m[3]||m[4].replace(/[.,;:]+$/,'');
    if(m[4]&&raw.endsWith(')')&&!raw.includes('('))raw=raw.slice(0,-1);
    try{
      const item=targetFor(raw);
      if(item&&!seen.has(item.target)){
        seen.add(item.target);results.push(item);
        if(results.length>=16)break;
      }
    }catch{ /* malformed URLs remain ordinary text */ }
  }
  return results;
}
