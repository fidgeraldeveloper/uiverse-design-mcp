import assert from 'node:assert/strict';
import { mkdtempDisposable,readFile,realpath,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir=import.meta.dirname;
const {components}=JSON.parse(await readFile(resolve(dir,'custom/.uiverse/project.json'),'utf8'));
const env=Object.fromEntries(['UIVERSE_HOME','XDG_DATA_HOME','PLAYWRIGHT_BROWSERS_PATH']
  .filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
const client=new Client({name:'studio-demo-check',version:'1.0.0'});
const transport=new StdioClientTransport({
  command:process.execPath, args:[resolve(dir,'../dist/cli.js'),'serve'], env
});
const calls=[];
async function call(name,args={},connection=client) {
  calls.push(name);
  const response=await connection.callTool({name,arguments:args});
  assert(!response.isError,name+' '+(response.structuredContent?.error?.code??''));
  return response.structuredContent;
}

// Exercise the real public kit in a short-lived home without adding packages
// to an existing account or copying the user's profile into the test.
async function checkKit() {
  const base=await realpath(tmpdir());
  await using temp=await mkdtempDisposable(resolve(base,'studio-primer-'));
  assert.equal(dirname(await realpath(temp.path)),base);
  const session=new Client({name:'studio-open-kit',version:'1.0.0'});
  const run=(name,args)=>call(name,args,session);
  try {
    await session.connect(new StdioClientTransport({
      command:process.execPath, args:[resolve(dir,'../dist/cli.js'),'serve'],
      env:{...env,UIVERSE_HOME:temp.path,UIVERSE_IMPORT_DIR:resolve(dir,'primer')}
    }));
    let job=await run('import_local_design_system',{path:'vendor'});
    for(let i=0;i<15 && job.state==='running';i++){
      await delay(2000);
      job=await run('get_job_status',{job_id:job.job_id});
    }
    assert.equal(job.state,'succeeded',job.error?.code);
    const {id}=job.result;
    const pack=await run('get_pack',{id});
    assert.equal(pack.source,'local_import');
    assert.equal(pack.version,'22.3.4');
    assert(pack.ready && pack.styles.includes('primer.css') && pack.licenses.includes('LICENSE'));
    const {system}=JSON.parse(await readFile(resolve(dir,'primer/.uiverse/project.json'),'utf8'));
    assert.equal('sha256:'+pack.checksum,system.packageChecksum);
    const file=await run('read_design_file',{id,path:'primer.css',limit:256});
    assert(file.content.includes('Primer CSS')&&file.nextOffset>0);
    assert.equal('sha256:'+file.checksum,system.checksum);
    const preview=await run('get_preview',{pack_id:id,width:520,height:340});
    assert(preview.offline && preview.resources>=1 && preview.blocked===0);
    const png=await readFile(preview.path);
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
    await writeFile(resolve(dir,'checks/primer-import.png'),png);
    return {source:pack.source,package:system.id,version:pack.version,checksum:pack.checksum,files:pack.fileCount};
  } finally { await session.close(); }
}

try {
  await client.connect(transport);
  const status=await call('server_status');
  assert(status.galaxy.ready,'Run node dist/cli.js sync galaxy first.');
  const source=await call('list_design_systems',{limit:3});
  const local=await call('list_packs',{limit:1});
  assert(Number.isInteger(local.total));
  const checked=[];
  for(const {id,author,query,sourceSha256} of components) {
    const matches=await call('search_components',{author,query,limit:30});
    assert(matches.items.some(entry=>entry.id===id),'Galaxy search changed. Review '+id);
    const code=await call('get_component',{id});
    const {raw}=await call('get_component',{id,raw:true});
    const actual=createHash('sha256').update(raw).digest('hex');
    assert.equal(sourceSha256,actual,'Galaxy source changed. Review diff before updating '+id);
    assert(code.html&&code.css&&code.license==='MIT');
    const render=await call('get_preview',{component_id:id,width:390,height:240});
    assert(render.offline&&render.mimeType==='image/png');
    const png=await readFile(render.path);
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
    console.log(id,render.path);
    checked.push({id,query,author,matched:matches.total,sourceSha256,preview:[render.width,render.height]});
  }
  const kit=await checkKit();
  const report={at:new Date().toISOString(),transport:status.transport,version:status.version,kit,
    galaxy:{commit:status.galaxy.commit,total:status.galaxy.total},
    publicDesign:{mode:source.mode,indexed:source.indexed,reported:source.reportedTotal},calls,checked};
  await writeFile(resolve(dir,'checks/studio.json'),JSON.stringify(report,null,2)+'\n');
} finally { await client.close(); }
