'use strict';
const $=id=>document.getElementById(id);
const deck=document.querySelector('.deck');
const filterButtons=[...document.querySelectorAll('.stages button')];
const audio=new Audio();
audio.volume=Number($('volume').value);
const time=seconds=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
const normalize=text=>text.trim().toLowerCase().replaceAll('ё','е');
const examples=[
  ['Медленный свет','Лера Соколова',1,96],
  ['Линия прибоя','Острова',0,118],
  ['Полдень','Марк Левин',2,105],
  ['После дождя','Лера Соколова',0,88],
  ['Высокая трава','Северный сад',1,124],
  ['Город на воде','Марк Левин',0,102],
  ['Час до рассвета','Острова',2,94]
].map(([name,artist,stage,bpm],id)=>({
  id, name, artist, stage, bpm, art:id%covers.length,
  duration:loopDuration(bpm), archived:id===6
}));
let db, current, editing, rows=[], trackList=[], waveform=[], stageFilter=0;
let archived=false;
let source=null;

function loadStore() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('amplitude-demo-v1-'+mode,1);
    req.onupgradeneeded=()=>req.result.createObjectStore('tracks',{keyPath:'id'});
    req.onerror=reject;
    req.onsuccess=()=>{
      db=req.result;
      const all=db.transaction('tracks').objectStore('tracks').getAll();
      all.onerror=reject;
      all.onsuccess=()=>resolve(all.result);
    };
  });
}
function storeTrack(track) {
  return new Promise((resolve,reject)=>{
    if(!db) return resolve();
    const tx=db.transaction('tracks','readwrite');
    tx.onabort=reject;
    tx.oncomplete=resolve;
    tx.objectStore('tracks').put(track);
  });
}
function notice(message) {
  $('notice').textContent=message;
  $('notice').hidden=false;
}
function make(tag,parent,cls='',content='') {
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=content;
  parent.append(node);
  return node;
}
function renderTable() {
  const query=normalize($('query').value);
  const scope=rows.filter(row=>row.archived===archived);
  $('count').textContent=scope.length;
  $('heading').textContent=archived?'Архив':'Треки';
  $('add').hidden=archived;
  $('archive').setAttribute('aria-current',archived?'page':'false');
  $('library').setAttribute('aria-current',archived?'false':'page');
  filterButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===stageFilter)));
  trackList=scope.filter(row=>
    (!stageFilter || row.stage===stageFilter-1) && normalize(row.name+' '+row.artist).includes(query)
  );
  $('tracks').replaceChildren();
  $('results').textContent='Найдено треков — '+trackList.length;
  $('empty').hidden=!!trackList.length;
  $('empty').querySelector('p').textContent=scope.length?'Треков с такими параметрами нет.':'Здесь пока нет треков.';
  $('clear').hidden=!scope.length;
  for (const track of trackList) {
    const tr=make('tr',$('tracks'));
    tr.dataset.track=track.id;
    const playButton=make('button',make('td',tr),'track');
    make('span',playButton,'row-icon');
    const art=make('img',playButton);
    art.src=covers[track.art]; art.alt='';
    const details=make('span',playButton,'details');
    make('strong',details,'track-name',track.name);
    make('span',details,'small-artist',track.artist);
    make('td',tr,'artist',track.artist);
    make('span',make('td',tr),'stage step-'+track.stage,stages[track.stage]);
    make('td',tr,'bpm',String(track.bpm));
    make('td',tr,'time',time(track.duration));
    const edit=make('button',make('td',tr),'edit '+primer('btn btn-sm'));
    edit.innerHTML=icon('edit');
    edit.setAttribute('aria-label','Изменить «'+track.name+'»');
    edit.addEventListener('click',()=>openEditor(track));
    playButton.addEventListener('click',()=>{
      if(current?.id!==track.id) selectTrack(track);
      toggle();
    });
  }
  indicateStatus();
}
function indicateStatus() {
  $('prev').disabled=$('next').disabled=trackList.length===0 ||
    (trackList.length===1 && trackList[0].id===current?.id);
  const active=!audio.paused;
  $('play').setAttribute('aria-label',active?'Пауза':'Воспроизвести');
  $('play').setAttribute('aria-pressed',String(active));
  [...$('tracks').children].forEach((tr,i)=>{
    const track=trackList[i];
    const selected=track.id===current?.id;
    const activeRow=selected&&active;
    tr.classList.toggle('selected',selected);
    const button=tr.querySelector('.track');
    button.setAttribute('aria-label',(activeRow?'Пауза':'Воспроизвести')+' «'+track.name+'», '+track.artist);
    button.setAttribute('aria-pressed',String(activeRow));
    tr.querySelector('.row-icon').innerHTML=icon(activeRow?'pause':selected?'live':'play');
  });
}
function draw() {
  if(!current) return;
  const canvas=$('wave');
  if(!canvas.clientWidth) return;
  const scale=devicePixelRatio;
  canvas.width=canvas.clientWidth*scale;
  canvas.height=canvas.clientHeight*scale;
  const g=canvas.getContext('2d');
  g.scale(scale,scale);
  const w=canvas.clientWidth,h=canvas.clientHeight;
  const count=Math.floor(w/4);
  const colors=getComputedStyle(deck);
  const peak=Math.max(...waveform,.01);
  const pos=audio.currentTime/current.duration;
  for(let col=0;col<count;col++){
    const start=Math.floor(col*waveform.length/count);
    const end=Math.max(start+1,Math.floor((col+1)*waveform.length/count));
    const values=waveform.slice(start,end);
    const height=3+(h-4)*Math.max(...values)/peak;
    g.fillStyle=colors.getPropertyValue(col/count<=pos?'--progress':'--wave');
    g.beginPath();
    g.roundRect(col*w/count,(h-height)/2,2.4,height,1.2);
    g.fill();
  }
}
function tick() {
  if(!current) return;
  const t=audio.currentTime;
  $('elapsed').textContent=time(t);
  $('seek').value=String(t);
  $('seek').setAttribute('aria-valuetext',time(t)+' из '+time(current.duration));
  $('cursor').style.left=Math.min(100,t/current.duration*100)+'%';
  draw();
}
function selectTrack(track) {
  audio.pause();
  audio.removeAttribute('src');
  if(source) URL.revokeObjectURL(source);
  current=track;
  deck.hidden=!track;
  if(track) {
    const recording=track.blob?track:sketch(track);
    source=URL.createObjectURL(recording.blob);
    audio.src=source;
    waveform=recording.bars;
    $('art').src=covers[track.art];
    $('title').textContent=track.name;
    $('artist').textContent=track.artist;
    $('duration').textContent=time(track.duration);
    $('seek').max=track.duration;
    tick();
  }
  indicateStatus();
}
async function toggle() {
  if(!audio.paused) {
    audio.pause();
    indicateStatus();
    return;
  }
  if(!current) return;
  try { await audio.play(); }
  catch(err) {
    if(err.name!=='AbortError') notice('Не удалось воспроизвести запись. Проверьте поддержку формата в браузере.');
  }
}
function skip(step) {
  const index=trackList.findIndex(track=>track.id===current?.id);
  const next=index<0?0:(index+trackList.length+step)%trackList.length;
  const playing=!audio.paused;
  selectTrack(trackList[next]);
  if(playing) toggle();
}
function syncSound() {
  const silent=audio.muted||!audio.volume;
  $('volume').value=audio.muted?0:audio.volume;
  $('sound').innerHTML=icon(silent?'mute':'sound');
  $('sound').setAttribute('aria-label',silent?'Включить звук':'Отключить звук');
}
function navigate(isArchive) {
  archived=isArchive;
  $('query').value='';
  stageFilter=0;
  renderTable();
  if(!current||current.archived!==archived||!rows.includes(current)) {
    selectTrack(trackList[0]);
    renderTable();
  }
}
function openEditor(track) {
  editing=track;
  $('form').reset();
  $('file-name').textContent='Файл не выбран';
  $('modal-heading').textContent=track?'Изменить трек':'Добавить трек';
  $('move').hidden=!track;
  $('move').textContent=archived?'Вернуть':'В архив';
  $('file-label').hidden=!!track;
  $('save').textContent=track?'Сохранить':'Добавить';
  $('error').hidden=true;
  $('form').querySelectorAll('[aria-invalid]').forEach(clearInvalid);
  if(track) {
    $('name').value=track.name; $('performer').value=track.artist;
    $('stage').value=track.stage; $('tempo').value=track.bpm;
  }
  $('editor').showModal();
}
function clearInvalid(input) {
  input.removeAttribute('aria-invalid');
  if(input===$('file')) input.setAttribute('aria-describedby','hint');
  else input.removeAttribute('aria-describedby');
}
function invalid(input,message) {
  $('form').querySelectorAll('[aria-invalid]').forEach(clearInvalid);
  $('error').textContent=message;
  $('error').hidden=false;
  input.setAttribute('aria-invalid','true');
  input.setAttribute('aria-describedby','error'+(input===$('file')?' hint':''));
  input.focus();
}
function busy(value) {
  $('form').setAttribute('aria-busy',String(value));
  for (const field of $('form').elements) field.disabled=value;
  $('save').textContent=value?'Сохраняем…':editing?'Сохранить':'Добавить';
}
async function submit(move) {
  if($('save').disabled) return;
  const name=$('name').value.trim(), artist=$('performer').value.trim();
  const stage=Number($('stage').value), bpm=Number($('tempo').value);
  const attachment=$('file').files[0];
  if(!move) {
    if(!name) return invalid($('name'),'Укажите название трека.');
    if(!artist) return invalid($('performer'),'Укажите имя артиста.');
    if(!$('tempo').validity.valid) return invalid($('tempo'),'Введите целое число от 30 до 240.');
  }
  let track=move?{...editing,archived:!archived}:{
    id:Date.now(), art:rows.length%covers.length, archived:false,
    ...editing, name, artist, stage, bpm
  };
  busy(true);
  try {
    if(!move&&attachment) {
      try { Object.assign(track,await inspectFile(attachment)); }
      catch(err) {
        busy(false);
        invalid($('file'),err.name==='Error'?err.message:'Не удалось прочитать запись. Попробуйте WAV или MP3.');
        return;
      }
    }
    if(!track.blob) track.duration=loopDuration(track.bpm);
    await storeTrack(track);
    if(editing) rows=rows.map(item=>item.id===track.id?track:item);
    else rows.unshift(track);
    $('editor').close();
    if(move) navigate(archived);
    else {
      stageFilter=0;
      $('query').value='';
      if(!editing||editing.id===current?.id) selectTrack(track);
      renderTable();
    }
    const returnTo=$('tracks').querySelector('[data-track="'+track.id+'"] .edit');
    (returnTo??$(archived?'archive':'library')).focus();
  } catch {
    $('error').textContent='Не удалось сохранить трек. Проверьте доступность хранилища браузера.';
    $('error').hidden=false;
  } finally { busy(false); }
}

$('add').onclick=()=>openEditor(null);
$('file').onchange=()=>{$('file-name').textContent=$('file').files[0]?.name||'Файл не выбран';};
$('close').onclick=$('cancel').onclick=()=>$('editor').close();
$('editor').oncancel=e=>{if($('save').disabled) e.preventDefault();};
$('move').onclick=()=>submit(true);
$('form').onsubmit=e=>{e.preventDefault();submit(false);};
$('form').oninput=()=>{$('form').querySelectorAll('[aria-invalid]').forEach(clearInvalid);$('error').hidden=true;};
$('play').onclick=toggle;
$('next').onclick=()=>skip(1);
$('prev').onclick=()=>skip(-1);
$('seek').oninput=e=>{audio.currentTime=Number(e.target.value);tick();};
$('volume').oninput=e=>{audio.muted=false;audio.volume=Number(e.target.value);syncSound();};
$('sound').onclick=()=>{
  if(audio.muted||!audio.volume){audio.muted=false;audio.volume=audio.volume||.65;}
  else audio.muted=true;
  syncSound();
};
$('library').onclick=()=>navigate(false);
$('archive').onclick=()=>navigate(true);
$('query').oninput=renderTable;
$('clear').onclick=()=>{navigate(archived);$('query').focus();};
filterButtons.forEach((b,i)=>b.onclick=()=>{stageFilter=i;renderTable();});
audio.onplay=audio.onpause=indicateStatus;
audio.ontimeupdate=tick;
audio.onended=()=>{audio.currentTime=0;tick();indicateStatus();};
new ResizeObserver(draw).observe($('wave'));

async function start() {
  let saved=[];
  try { saved=await loadStore(); }
  catch { db=null; notice('Браузер ограничил хранилище. Изменения действуют до закрытия страницы.'); }
  rows=[...saved.filter(r=>r.id>=examples.length).reverse(),
    ...examples.map(item=>saved.find(r=>r.id===item.id)??item)];
  navigate(archived);
  $('add').disabled=false;
}
start();
