import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { decision } from '../skills/uiverse-design-orchestrator/scripts/mode.mjs';

const root=import.meta.dirname;
const reports=[];
const chromiumBrowser=await chromium.launch();
const sizes=[[1440,1010],[768,1024],[390,844],[320,720]];

function waveFixture() {
  // One second of PCM for the local audio-file import test.
  const data=Buffer.alloc(16044);
  data.write('RIFF');data.writeUInt32LE(16036,4);data.write('WAVEfmt ',8);
  data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
  data.writeUInt32LE(8000,24);data.writeUInt32LE(16000,28);data.writeUInt16LE(2,32);
  data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(16000,40);
  for(let i=0;i<8000;i++)data.writeInt16LE(Math.round(600*Math.sin(i*Math.PI/12)),44+i*2);
  return data;
}

async function verify(variant) {
  const dir=resolve(root,variant);
  const manifest=JSON.parse(await readFile(resolve(dir,'.uiverse/project.json'),'utf8'));
  assert.equal(decision(manifest).state,'unconfirmed');
  for(const entry of [manifest.system,...manifest.components,...manifest.fonts].filter(Boolean)){
    for(const file of entry.localFiles)assert((await readFile(resolve(dir,file))).byteLength>0);
    if(entry.checksumFile){
      const hash=createHash('sha256').update(await readFile(resolve(dir,entry.checksumFile))).digest('hex');
      assert.equal(entry.checksum,'sha256:'+hash);
    }
  }
  const context=await chromiumBrowser.newContext({viewport:{width:1440,height:1010},locale:'ru-RU',serviceWorkers:'block'});
  const page=await context.newPage();
  const issues=[];
  const file=pathToFileURL(resolve(dir,'index.html')).href;
  page.on('console',message=>{if(['warning','error'].includes(message.type()))issues.push(message.text());});
  page.on('pageerror',err=>issues.push(err.message));
  page.on('requestfailed',req=>issues.push([req.resourceType(),req.failure().errorText]));
  await context.route(/^https?:/,route=>{issues.push('External request');return route.abort();});
  const el=selector=>page.locator(selector);
  const text=selector=>el(selector).textContent();
  const style=(selector,property)=>el(selector).evaluate((node,key)=>getComputedStyle(node)[key],property);
  const count=()=>el('#tracks tr').count();
  const hasOverflow=()=>page.evaluate(()=>document.documentElement.scrollWidth>innerWidth ||
    document.querySelectorAll('dialog[open]').length>0 && document.querySelector('dialog').scrollWidth>document.querySelector('dialog').clientWidth);
  await page.goto(file);
  await el('#tracks .track').first().waitFor();
  assert.equal(await count(),6);
  assert.equal(await el('link[href*="primer.css"]').count(),variant==='primer'?1:0);
  assert.equal(await el('table').count(),1);
  assert.equal(await el('[role=alert]').count(),1);
  await page.evaluate(()=>document.fonts.ready);
  const stageRatios=await page.locator('.stage').evaluateAll(nodes=>{
    function luminance(rgb) {
      const channels=rgb.match(/\d+/g).map(channel=>Number(channel)/255)
        .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
      return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
    }
    return nodes.map(node=>{
      const css=getComputedStyle(node);
      if(css.backgroundColor.startsWith('rgba'))return 0;
      return (luminance(css.backgroundColor)+.05)/(luminance(css.color)+.05);
    });
  });
  assert(Math.min(...stageRatios)>=4.5,'Stage label contrast');
  const session=await context.newCDPSession(page);
  await session.send('DOM.enable');await session.send('CSS.enable');
  const {root:document}=await session.send('DOM.getDocument');
  const {nodeId}=await session.send('DOM.querySelector',{nodeId:document.nodeId,selector:'#title'});
  const {fonts}=await session.send('CSS.getPlatformFontsForNode',{nodeId});
  assert(fonts.some(f=>f.glyphCount>8));
  if(variant==='custom') assert(fonts.some(f=>f.isCustomFont&&f.familyName.includes('Manrope')));
  await session.detach();

  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    assert.equal(await hasOverflow(),false,'Overflow at '+width);
    await page.screenshot({path:resolve(root,'checks',variant+'-'+width+'.png')});
  }
  await page.setViewportSize({width:1440,height:1010});
  await page.keyboard.press('Tab');
  assert.equal(await el(':focus').getAttribute('id'),'library');
  assert.equal(await style('#library','outlineStyle'),'solid');
  await page.keyboard.press('Tab');await page.keyboard.press('Enter');
  assert.equal(await text('#heading'),'Архив');
  assert.equal(await count(),1);
  assert(await el('#next').isDisabled());
  await page.keyboard.press('Shift+Tab');await page.keyboard.press('Enter');
  assert.equal(await count(),6);
  await page.emulateMedia({reducedMotion:'reduce'});
  const before=await style('#add','backgroundColor');
  await el('#add').hover();
  assert.notEqual(await style('#add','backgroundColor'),before);
  assert.equal(await style('#add','transitionDuration'),'0s');
  await page.mouse.down();
  assert.notEqual(await style('#add','transform'),'none');
  await page.mouse.up();
  await el('#editor').waitFor();
  assert.equal(await el(':focus').getAttribute('id'),'name');
  await page.keyboard.press('Escape');
  assert(!await el('#editor').isVisible());
  await el('#play').click();
  await page.waitForFunction(()=>document.querySelector('#elapsed').textContent!=='0:00');
  assert.equal(await el('#play').getAttribute('aria-pressed'),'true');
  await el('#play').click();
  await el('#play[aria-pressed="false"]').waitFor({timeout:2000});
  await el('#seek').press('End');
  await el('#seek').press('ArrowLeft');
  assert(Number(await el('#seek').inputValue())>29);
  await el('#sound').click();
  assert.equal(await el('#volume').inputValue(),'0');
  await el('#sound').click();
  assert.equal(await el('#volume').inputValue(),'0.65');
  await el('#next').click();
  assert.equal(await text('#title'),'Линия прибоя');
  await el('#prev').click();
  await el('#query').fill('ЛЕРА');
  assert.equal(await count(),2);
  await page.getByRole('button',{name:'Сведение',exact:true}).click();
  assert.equal(await count(),1);
  await el('#query').fill('нет результатов');
  assert(await el('#empty').isVisible());
  await el('#clear').click();
  assert.equal(await count(),6);
  await page.setViewportSize({width:390,height:844});
  await el('#add').click();
  await el('#save').click();
  assert.match(await text('#error'),/название/);
  assert.equal(await el('#name').getAttribute('aria-invalid'),'true');
  await page.screenshot({path:resolve(root,'checks',variant+'-form.png')});
  const title='Тест '+('Ш'.repeat(90));
  await el('#name').fill(title);
  await el('#performer').fill('Группа <b>Тест</b>');
  await el('#tempo').fill('900');
  await el('#save').click();
  assert.match(await text('#error'),/240/);
  await el('#tempo').fill('112');
  await el('#stage').selectOption('2');
  await el('#file').setInputFiles({name:'invalid.wav',mimeType:'audio/wav',buffer:Buffer.from('bad')});
  assert.equal(await text('#file-name'),'invalid.wav');
  await el('#save').click();
  await el('#error').waitFor();
  assert.match(await text('#error'),/WAV/);
  await el('#file').setInputFiles({name:'original.wav',mimeType:'audio/wav',buffer:waveFixture()});
  await page.evaluate(()=>{
    const form=document.querySelector('#form');
    new MutationObserver(()=>{
      if(form.getAttribute('aria-busy')==='true'&&form.querySelector('#save').disabled)
        form.dataset.observedBusy='yes';
    }).observe(form,{attributes:true,attributeFilter:['aria-busy']});
  });
  await el('#save').click();
  await el('#editor').waitFor({state:'hidden'});
  assert.equal(await el('#form').getAttribute('data-observed-busy'),'yes');
  assert.equal(await count(),7);
  assert.equal(await text('#duration'),'0:01');
  assert.equal(await text('#title'),title);
  assert.equal(await text('#artist'),'Группа <b>Тест</b>');
  assert.equal(await el('#artist b').count(),0);
  await page.setViewportSize({width:320,height:720});
  assert.equal(await hasOverflow(),false);
  await page.reload();
  await el('#tracks .track').first().waitFor();
  assert.equal(await text('#title'),title);
  await el('#tracks .edit').first().click();
  assert.equal(await hasOverflow(),false);
  await el('#name').fill('Проба');
  await el('#save').click();
  await el('#editor').waitFor({state:'hidden'});
  assert.equal(await text('#title'),'Проба');
  await el('#tracks .edit').first().click();
  await el('#move').click();
  await el('#editor').waitFor({state:'hidden'});
  assert.equal(await count(),6);
  await el('#archive').click();
  assert.equal(await count(),2);
  assert.equal(await text('#title'),'Проба');
  await el('#tracks .edit').first().click();
  await el('#move').click();
  await el('#editor').waitFor({state:'hidden'});
  await el('#library').click();
  assert.equal(await count(),7);
  await el('#query').fill('Полдень');
  await el('.track').click();
  assert.equal(await text('#title'),'Полдень');
  await el('#play').click();
  assert(await el('#next').isDisabled());
  assert.deepEqual(issues,[]);
  reports.push({variant,fonts,sizes,minimumStageContrast:Math.min(...stageRatios),issues,scenarios:[
    'keyboard + focus','hover + pressed','disabled + loading','reduced motion',
    'playback + seek + mute + navigation','search + filters + empty',
    'create + errors + WAV import + persistence','edit + archive + restore',
    'long title + literal markup + overflow','isolated demo decision'
  ]});
  await context.close();
  console.log(variant,'passed',fonts);
}
try {
  for(const variant of ['custom','primer']) await verify(variant);
  await writeFile(resolve(root,'checks/results.json'),
    JSON.stringify({at:new Date().toISOString(),os:process.platform,browser:'Chromium '+chromiumBrowser.version(),reports},null,2)+'\n');
} finally { await chromiumBrowser.close(); }
