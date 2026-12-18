// VENDORED: copied unchanged from ai-chat-organizer/graph.js at commit 9b95e0f. Do not edit here: change the extension and copy again (tools/chats/vendor.test.mjs checks the copy).
// graph.js — dependency-free knowledge graph over chats, captures and memories.
// v8 rebuild. What changed vs v7.2 and why:
//  - v7.2 linked EVERY pair of chats that shared a category, folder or day → a hairball of up to
//    n²/2 edges. Now item↔item links come only from shared distinctive keywords (TF-IDF, via an
//    inverted index, no n² scan) and each item keeps only its top K links (per-node cap).
//    Categories, providers and folders are HUB nodes instead of all-pairs links.
//  - Communities are found on the item↔item keyword links only, so hubs can't swallow everything.
//  - Layout runs in a Web Worker (graph-layout-worker.js, Barnes–Hut), not on the page thread.
import { providerOf, providerLabel } from './db.js';

const STOP = new Set('a an the and or of to in on for with is are was were be by at from as it this that you your we our they their he she his her not no yes if but so do does did can could will would should may might have has had what when where who why how then than too very just also here there into about which like more some any each only other use using make want need get one two new i me my its let lets sure okay ok thanks thank please'.split(' '));
export function tokenizeLocal(text){ return (String(text||'').toLowerCase().match(/[a-z0-9ऀ-ॿ][a-z0-9_ऀ-ॿ-]+/g)||[]).filter(t=>t.length>2 && !STOP.has(t) && !/^\d+$/.test(t)).slice(0,3000); }

export function computeTFIDF(docs){
  const N = Math.max(1, docs.length); const df = {};
  const per = docs.map(d=>{ const toks = tokenizeLocal(d.text); const f={}; for(const t of toks) f[t]=(f[t]||0)+1; for(const t of Object.keys(f)) df[t]=(df[t]||0)+1; return {d, f, total: Math.max(1,toks.length)}; });
  for(const {d,f,total} of per){
    d.keywords = Object.entries(f).map(([t,c])=>[t,(c/total)*(Math.log((N+1)/((df[t]||1)+1))+1)]).sort((a,b)=>b[1]-a[1]).slice(0,12).map(([t])=>t);
  }
  return df;
}

// The messages part is cut at 20,000 characters. Collected only that far: joining every message of
// every chat first (13.6 M characters for 1,169 chats) and then cutting was most of the graph's cost.
const MSG_TEXT = 20000;
export function messagesText(msgs){ let out=''; for(const m of msgs||[]){ out += (out?' ':'') + (m && m.text || ''); if(out.length>=MSG_TEXT) break; } return out.slice(0,MSG_TEXT); }
const chatText = c => (c.title||'')+' '+(c.title||'')+' '+(c.firstPrompt||'')+' '+messagesText(c.messages);
const capText = c => (c.title||'')+' '+(c.caption||'')+' '+(c.transcript||'');

// opts: {captures, memories, insights, showFolders, k}
// insights (request 64): each kept or draft insight written by myind-chats is a node joined to the chats it cites;
// dropped ones and ones whose chats are not in this graph are left out.
export function buildGraph(chats, opts={}){
  const captures = opts.captures||[], memories = opts.memories||[], K = opts.k||4;
  const nodes=[]; const edges=[]; const nodeById=new Map(); const edgeMap=new Map();
  const add=(id,label,kind,extra={})=>{ if(nodeById.has(id)) return nodeById.get(id); const n={id,label:String(label||id).slice(0,90),kind,degree:0,pageRank:0,community:id,x:0,y:0,...extra}; nodes.push(n); nodeById.set(id,n); return n; };
  const link=(a,b,w,why)=>{ if(a===b||!nodeById.has(a)||!nodeById.has(b)) return; const key=a<b?a+'|'+b:b+'|'+a; const e=edgeMap.get(key); if(e){ e.weight=Math.min(6,e.weight+w); if(!e.why.includes(why)) e.why.push(why); return; } const ne={source:a,target:b,weight:w,why:[why]}; edgeMap.set(key,ne); edges.push(ne); };

  const docs=[...chats.map(c=>({id:'chat:'+c.id,item:c,kind:'chat',text:chatText(c)})), ...captures.map(c=>({id:'cap:'+c.id,item:c,kind:'capture',text:capText(c)}))];
  const df = computeTFIDF(docs); const N = Math.max(1, docs.length);
  for(const d of docs){
    if(d.kind==='chat') add(d.id, d.item.title||'Untitled', 'chat', {chat:d.item, provider:providerOf(d.item), keywords:d.keywords});
    else add(d.id, d.item.title||d.item.url, 'capture', {capture:d.item, keywords:d.keywords});
  }
  for(const c of chats){
    const p=providerOf(c); add('prov:'+p, providerLabel(p), 'provider', {provider:p}); link('chat:'+c.id,'prov:'+p,0.6,'provider');
    const cat=c.category||'Other'; if(cat!=='Other'){ add('cat:'+cat, cat, 'category'); link('chat:'+c.id,'cat:'+cat,0.8,'category'); }
    if(opts.showFolders && c.folder && c.folder!=='Inbox'){ add('folder:'+c.folder, c.folder, 'folder'); link('chat:'+c.id,'folder:'+c.folder,0.6,'folder'); }
  }
  for(const c of captures){ const cat=c.category||'Other'; if(cat!=='Other'){ add('cat:'+cat, cat, 'category'); link('cap:'+c.id,'cat:'+cat,0.8,'category'); } }
  for(const m of memories){
    add('mem:'+m.id, m.fact, 'memory', {memory:m});
    for(const s of (m.sourceIds||[])){ if(s.startsWith('chat:')) link('mem:'+m.id, s, 1.2, 'source'); if(s.startsWith('capture:')) link('mem:'+m.id, 'cap:'+s.slice(8), 1.2, 'source'); }
  }
  for(const x of (opts.insights||[])){
    if(!x || x.status==='dropped') continue; const src=[...new Set((x.sources||[]).map(s=>'chat:'+s.chat))].filter(id=>nodeById.has(id)); if(!src.length) continue;
    const id='ins:'+x.id; add(id, x.title||x.kind, 'insight', {insight:x, insKind:x.kind, status:x.status}); for(const s of src) link(id, s, 1.4, 'source');
  }
  const maxDf = Math.max(3, Math.floor(N*0.6)); // words in most items say nothing; idf down-weights the rest
  const inv = new Map();
  for(const d of docs) for(const k of d.keywords){ const n=df[k]||0; if(n<2||n>maxDf) continue; if(!inv.has(k)) inv.set(k,[]); inv.get(k).push(d); }
  for(const d of docs){
    const score=new Map(); const why=new Map();
    for(const k of d.keywords){ const list=inv.get(k); if(!list) continue; const idf=Math.log(N/(df[k]||1)); for(const o of list){ if(o===d) continue; score.set(o.id,(score.get(o.id)||0)+idf); if(!why.has(o.id)) why.set(o.id,[]); why.get(o.id).push(k); } }
    [...score.entries()].filter(([,s])=>s>=1.2).sort((a,b)=>b[1]-a[1]).slice(0,K).forEach(([oid,s])=>link(d.id, oid, Math.min(4, 0.6+s/3), 'keywords: '+why.get(oid).slice(0,3).join(', ')));
  }
  for(const e of edges){ nodeById.get(e.source).degree+=e.weight; nodeById.get(e.target).degree+=e.weight; }
  return {nodes, edges, nodeById};
}

export function pageRank(graph, iterations=30, damping=0.85){
  const {nodes, edges}=graph; const N=Math.max(1,nodes.length);
  const out=new Map(nodes.map(n=>[n.id,0])); const nb=new Map(nodes.map(n=>[n.id,[]]));
  for(const e of edges){ out.set(e.source,out.get(e.source)+e.weight); out.set(e.target,out.get(e.target)+e.weight); nb.get(e.source).push([e.target,e.weight]); nb.get(e.target).push([e.source,e.weight]); }
  let pr=new Map(nodes.map(n=>[n.id,1/N]));
  for(let it=0;it<iterations;it++){ const next=new Map(); for(const n of nodes){ let s=0; for(const [o,w] of nb.get(n.id)) s+=pr.get(o)*w/(out.get(o)||1); next.set(n.id,(1-damping)/N+damping*s); } pr=next; }
  let max=0; for(const n of nodes){ n.pageRank=pr.get(n.id); max=Math.max(max,n.pageRank); }
  for(const n of nodes) n.prNorm = max ? n.pageRank/max : 0;
  return nodes.slice().sort((a,b)=>b.pageRank-a.pageRank);
}

// Weighted label propagation on item↔item keyword links only (hubs excluded), deterministic.
export function communities(graph, passes=10){
  const items = graph.nodes.filter(n=>n.kind==='chat'||n.kind==='capture');
  const nb = new Map(items.map(n=>[n.id,[]]));
  for(const e of graph.edges){ if(nb.has(e.source)&&nb.has(e.target)){ nb.get(e.source).push([e.target,e.weight]); nb.get(e.target).push([e.source,e.weight]); } }
  for(const n of items) n.community=n.id;
  for(let p=0;p<passes;p++){ let moved=false; for(const n of items){ const sc={}; for(const [o,w] of nb.get(n.id)){ const c=graph.nodeById.get(o).community; sc[c]=(sc[c]||0)+w; } let best=n.community, bs=-1; for(const [c,s] of Object.entries(sc)){ if(s>bs+1e-9 || (Math.abs(s-bs)<1e-9 && c<best)){ bs=s; best=c; } } if(bs>0 && best!==n.community){ n.community=best; moved=true; } } if(!moved) break; }
  const groups=new Map(); for(const n of items){ if(!groups.has(n.community)) groups.set(n.community,[]); groups.get(n.community).push(n); }
  return [...groups.values()].sort((a,b)=>b.length-a.length);
}

export function graphInsights(graph){
  const ranked=pageRank(graph); const comms=communities(graph);
  const items=graph.nodes.filter(n=>n.kind==='chat'||n.kind==='capture');
  const itemLinks=new Map(items.map(n=>[n.id,0]));
  for(const e of graph.edges){ if(itemLinks.has(e.source)&&itemLinks.has(e.target)){ itemLinks.set(e.source,itemLinks.get(e.source)+1); itemLinks.set(e.target,itemLinks.get(e.target)+1); } }
  const orphans=items.filter(n=>!itemLinks.get(n.id));
  const bridges=[];
  for(const n of items){ const touched=new Set(); for(const e of graph.edges){ const o=e.source===n.id?e.target:e.target===n.id?e.source:null; if(o&&itemLinks.has(o)) touched.add(graph.nodeById.get(o).community); } touched.delete(n.community); if(touched.size>=1) bridges.push({node:n,connects:touched.size+1}); }
  bridges.sort((a,b)=>b.connects-a.connects);
  const communitiesOut=comms.filter(m=>m.length>1).map((members,i)=>{ const kw={}; const prov={}; for(const m of members){ for(const k of (m.keywords||[]).slice(0,5)) kw[k]=(kw[k]||0)+1; if(m.provider) prov[m.provider]=(prov[m.provider]||0)+1; } const topKw=Object.entries(kw).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([k])=>k); return {index:i,size:members.length,chatCount:members.filter(m=>m.kind==='chat').length,label:topKw.join(' · ')||('Cluster '+(i+1)),members,topKw,providers:prov}; });
  return {totalNodes:graph.nodes.length,totalEdges:graph.edges.length,topHubs:ranked.filter(n=>n.kind==='chat').slice(0,8),communities:communitiesOut,orphans,bridges:bridges.slice(0,8)};
}

export function neighboursOf(graph, nodeId){ const out=new Set([nodeId]); for(const e of graph.edges){ if(e.source===nodeId) out.add(e.target); if(e.target===nodeId) out.add(e.source); } return out; }
