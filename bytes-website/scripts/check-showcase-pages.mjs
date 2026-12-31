import {readFileSync,existsSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {projects} from '../src/showcase-content.js';
import {publishedProjects,featuredProjects,kindLabels,escapeHTML} from '../src/showcase-html.js';

const site=fileURLToPath(new URL('../',import.meta.url));
const dist=join(site,'dist');
const defaultRead=p=>existsSync(join(dist,p))?readFileSync(join(dist,p),'utf8'):'';
const defaultExists=p=>existsSync(join(dist,p));
const defaultBytes=p=>readFileSync(join(dist,p));
const defaultListCases=()=>existsSync(join(dist,'projects'))?readdirSync(join(dist,'projects'),{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name):[];
const publicProjects=publishedProjects(projects);
export function auditShowcase({read=defaultRead,exists=defaultExists,bytes=defaultBytes,listCases=defaultListCases}={}) {
 const failures=[],check=(ok,m)=>{if(!ok)failures.push(m);};
 const routes=['/ai-chatbot/','/projects/',...publicProjects.map(p=>p.caseStudyPath)];
 const titles=new Set();
 const map=read('sitemap.xml');
 const builtCases=listCases().slice().sort();
 check(JSON.stringify(builtCases)===JSON.stringify(publicProjects.map(p=>p.id).slice().sort()),'built case routes differ from the catalogue: '+builtCases.join(','));
 for(const route of routes){
  const html=read(route.slice(1)+'index.html');
  check(!!html,route+': missing built page');
  check((html.match(/<h1[\s>]/g)||[]).length===1,route+': one H1 required');
  const title=html.match(/<title>([^<]+)<\/title>/)?.[1];
  check(title&&!titles.has(title),route+': missing/duplicate title');titles.add(title);
  check(/<meta name="description" content="[^"]+"/.test(html),route+': missing description');
  check(html.includes('href="https://web.bytesfx.com'+route+'"'),route+': canonical missing');
  check(html.includes('href="/onboarding/"'),route+': trial action missing');
  const record=publicProjects.find(p=>route===p.caseStudyPath);
  if(record){
   check(html.includes('<meta name="description" content="'+escapeHTML(record.summary)+'">'),route+': shell description differs from the catalogue summary');
   check(html.includes('<meta property="og:description" content="'+escapeHTML(record.summary)+'">'),route+': og description differs from the catalogue summary');
   check(html.includes('<meta property="og:title" content="'+escapeHTML(record.title+' | BytesFX Project')+'">'),route+': og title differs from the catalogue title');
  }
  const nav=html.match(/<ul class="nav-links"[\s\S]*?<\/ul>/)?.[0]||'';
  check(/href="\/projects\/" class="nav-item nav-work"/.test(nav),route+': Our Work navigation missing');
  if(route.startsWith('/projects/'))check(/nav-work" aria-current="(?:page|location)"/.test(nav),route+': current section missing');
  check(!html.includes('<!--@')&&!/\{\{\w+\}\}/.test(html),route+': unfilled marker');
  check(!/<iframe\b/i.test(html),route+': iframe forbidden');
  check(!/href="https?:\/\/(?:www\.)?github\.com\//i.test(html),route+': public repository link present');
  for(const draft of projects.filter(p=>p.publishState==='draft'))check(!html.toLowerCase().includes(draft.id),route+': draft leaked');
  for(const m of html.matchAll(/(?:href|src|srcset)="(\/[^"]*)"/g)){
   const u=new URL(m[1],'https://web.bytesfx.com');
   const pathname=decodeURIComponent(u.pathname);
   const local=pathname.endsWith('/')?pathname.slice(1)+'index.html':pathname.slice(1);
   check(exists(local)||exists(local+'.html'),route+': broken local path '+pathname); // Cloudflare serves x.html at /x
  }
  for(const m of html.matchAll(/<img\b[^>]*src="(\/projects\/[^"]+)"[^>]*>/g)){
   const tag=m[0];
   check(/\balt="[^"]+"/.test(tag)&&/\bwidth="[1-9]\d*"/.test(tag)&&/\bheight="[1-9]\d*"/.test(tag),route+': missing image metadata '+m[1]);
  }
 }
 const cb=read('ai-chatbot/index.html');
 const featured=[...cb.matchAll(/data-project="([^"]+)"/g)].map(m=>m[1]);
 check(JSON.stringify(featured)===JSON.stringify(featuredProjects(projects).map(p=>p.id)),'featured count/order mismatch');
 check(cb.indexOf('id="product-workflow"')<cb.indexOf('id="projects"')&&cb.indexOf('id="projects"')<cb.indexOf('id="how"'),'product/project/setup sequence incorrect');
 for(const term of ['Inbox','Priority','Opportunity','Campaigns','Closed','Won','Lost','synthetic sample data','review'])check(cb.includes(term),'missing product proof '+term);
 for(const p of publicProjects){
  const html=read(p.caseStudyPath.slice(1)+'index.html');
  check(html.includes(kindLabels[p.kind]),p.id+': kind label missing');
  check(html.includes('Built by BytesFX')&&html.includes('complete delivery'),p.id+': ownership missing');
  check(p.deliveryScope.every(scope=>html.includes(scope)),p.id+': delivery scope missing');
  check(html.includes('aria-label="Project workflow"'),p.id+': system workflow missing');
  const laneCount=(html.match(/class="showcase-flow-lane"/g)||[]).length;
  check(laneCount===p.workflow.lanes.length,p.id+': workflow lane count differs');
  check((html.match(/class="showcase-scope-section"/g)||[]).length===p.sections.length,p.id+': system explanation missing');
 }
 const home=read('index.html'),index=read('projects/index.html');
 check(home.includes('class="nav-item nav-work"')&&home.includes('id="homeProjects"')&&home.includes('Explore Our Work'),'homepage discovery missing');
 check(index.includes('What we’ve built')&&index.includes('Built by BytesFX'),'showcase positioning missing');
 check(!index.includes('data-project="bytesfx"'),'BytesFX leads the index and must not repeat as a card');
 check(index.includes('<a href="/projects/bytesfx/">View project'),'the index lead must open the BytesFX case study');
 check(publicProjects.length===8,'eight published case studies expected');
 const caseUrls=publicProjects.map(p=>'https://web.bytesfx.com'+p.caseStudyPath);
 check(caseUrls.every(u=>map.includes('<loc>'+u+'</loc>')),'sitemap case URL missing');
 for(const route of routes.slice(1))check(map.includes('<loc>https://web.bytesfx.com'+route+'</loc>'),'sitemap route missing '+route);
 for(const draft of projects.filter(p=>p.publishState==='draft')){
  check(!map.toLowerCase().includes(draft.id),'draft sitemap leak');
  check(!exists('projects/'+draft.id+'/index.html'),'draft built route exists');
 }
 check(!exists('__showcase-fixtures.json'),'temporary capture fixtures shipped');
 for(const p of publicProjects){
  for(const image of [p.image,p.example?.image,...(p.screens?.items||[]).map(item=>item.image)].filter(Boolean)){
   const local=image.src.slice(1),present=exists(local);
   check(present,p.id+': missing image '+image.src);
   if(!present)continue;
   const data=bytes(local);
   check(data.readUInt32BE(16)===image.width&&data.readUInt32BE(20)===image.height,p.id+': PNG dimensions differ from metadata '+image.src);
   if(!image.webp)continue;
   const webpLocal=image.webp.slice(1),webpPresent=exists(webpLocal);
   check(webpPresent,p.id+': missing image '+image.webp);
   if(!webpPresent)continue;
   const webp=bytes(webpLocal);
   check(webp.toString('latin1',0,4)==='RIFF'&&webp.toString('latin1',8,12)==='WEBP',p.id+': not a WebP file '+image.webp);
   // The lighter copy exists to save weight: one that is not smaller than the PNG is a mistake.
   check(webp.length<data.length,p.id+': WebP is not smaller than the PNG '+image.webp);
  }
 }
 return failures;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const failures=auditShowcase();
 let mutants=[];
 if(process.argv.includes('--self-test')){
  const chatbotPage=change=>({read:p=>p==='ai-chatbot/index.html'?change(defaultRead(p)):defaultRead(p)});
  const sitemapFile=change=>({read:p=>p==='sitemap.xml'?change(defaultRead(p)):defaultRead(p)});
  const gone='projects/pivot-till.png';
  mutants=[
   chatbotPage(s=>s.replace('data-project="pivot-parlor"','data-project="bytescrm"')),
   chatbotPage(s=>s.replace('src="/projects/pivot-parlor.png"','src="/projects/missing.png"')),
   chatbotPage(s=>s.replace('width="1440"','width="0"')),
   chatbotPage(s=>s.replace('<!--@ld-->','')+'<iframe src="https://example.com"></iframe>'),
   chatbotPage(s=>s.replace('href="/onboarding/"','href="/missing-trial/"')),
   // A case image missing from dist must be reported by name, not crash the audit.
   {exists:p=>p!==gone&&defaultExists(p),bytes:p=>{if(p===gone)throw new Error('ENOENT '+p);return defaultBytes(p);},expect:'missing image /'+gone},
   // The same holds for a WebP copy, and a file that is not WebP must not pass as one.
   {exists:p=>p!=='projects/pivot-parlor.webp'&&defaultExists(p),expect:'missing image /projects/pivot-parlor.webp'},
   {bytes:p=>p==='projects/pivot-parlor.webp'?defaultBytes('projects/pivot-parlor.png'):defaultBytes(p),expect:'not a WebP file /projects/pivot-parlor.webp'},
   // The sitemap and the built case directories must match the catalogue exactly.
   sitemapFile(s=>s.replace(/\s*<url><loc>https:\/\/web\.bytesfx\.com\/projects\/bytesfx\/<\/loc><\/url>/,'')),
   {listCases:()=>defaultListCases().filter(id=>id!=='bytesfx')}
  ];
  for(const {expect,...options} of mutants){
   const found=auditShowcase(options);
   if(!found.length||(expect&&!found.some(f=>f.endsWith(expect))))failures.push('checker mutation escaped detection');
  }
 }
 if(failures.length){failures.forEach(f=>console.error('[showcase] '+f));process.exitCode=1;}
 else console.log('[showcase] '+(publicProjects.length+2)+' built pages, navigation, ownership, published routes, image metadata, trial paths and draft boundary verified'+(process.argv.includes('--self-test')?'; '+mutants.length+' negative mutations detected':''));
}
