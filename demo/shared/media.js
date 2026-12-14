'use strict';
// Draw six original, grain-printed sleeves at thumbnail and player resolution.
const sleeves = [
  ['#2b116b','#e35491','#ffbd6d','#fcecba','#301858'],
  ['#022642','#078086','#66f2e0','#b3ffd9','#05324b'],
  ['#cf1f2c','#ff7047','#f9c779','#fff0b0','#641e35'],
  ['#1a1245','#4271ee','#e1b4ef','#ffffff','#151b68'],
  ['#252916','#929947','#d4e5ac','#fee495','#182823'],
  ['#33194e','#d859b9','#595de4','#f2d2e8','#211243']
];
function cover(index) {
  const size = 440;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const [ink,mid,sky,sun,dark] = sleeves[index];
  const gradient = ctx.createLinearGradient(0,0,180,size);
  gradient.addColorStop(0,ink);
  gradient.addColorStop(.42,mid);
  gradient.addColorStop(.7,sky);
  gradient.addColorStop(1,dark);
  ctx.fillStyle = gradient;
  ctx.fillRect(0,0,size,size);
  function circle(x,y,r,color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fill();
  }
  if (index % 2 === 0) {
    const x = [268,0,145,0,230][index];
    circle(x,181,96,sun);
    for(let i=0;i<6;i++) {
      ctx.fillStyle=dark;
      ctx.globalAlpha=.28+i*.1;
      ctx.beginPath();
      ctx.moveTo(0,size);
      for(let j=0;j<=size;j++) {
        const height = 220+i*38+46*Math.sin(.012*j+index+i*1.52)
          +12*Math.sin(.026*j+index*5+i)+3*Math.cos(.18*j+i)*Math.sin(.19*j+i);
        ctx.lineTo(j,height);
      }
      ctx.lineTo(size,size);
      ctx.fill();
    }
  } else {
    ctx.strokeStyle=sun;
    ctx.lineWidth=2.9;
    for(let i=0;i<43;i++) {
      ctx.beginPath();
      ctx.ellipse(145+index*16,310-i*4,188-i*2.7,140-i*2.4,i*.0355*index,0,Math.PI*2);
      ctx.stroke();
    }
  }
  const pixels=ctx.getImageData(0,0,size,size);
  let seed=127;
  for(let i=0;i<pixels.data.length;i+=4) {
    seed=seed*16807%2147483647;
    const jitter=38*(seed/2147483647-.5);
    for(let j=0;j<3;j++) pixels.data[i+j]+=jitter;
  }
  ctx.putImageData(pixels,0,0);
  return canvas.toDataURL('image/jpeg',.89);
}
const covers=sleeves.map((_,i)=>cover(i));

// Build a local 16-bit mono WAV. Both the displayed waveform and playback use these samples.
const loopDuration = bpm => 48*60/bpm;
function sketch({bpm, art}) {
  const rate=16000;
  const n=Math.floor(loopDuration(bpm)*rate);
  const bytes=new ArrayBuffer(44+n*2);
  const view=new DataView(bytes);
  const text=(offset,value)=>[...value].forEach((ch,i)=>view.setUint8(offset+i,ch.charCodeAt(0)));
  const u32=(offset,value)=>view.setUint32(offset,value,true);
  text(0,'RIFF'); u32(4,36+2*n); text(8,'WAVEfmt '); u32(16,16);
  view.setUint16(20,1,true); view.setUint16(22,1,true); u32(24,rate);
  u32(28,rate*2); view.setUint16(32,2,true); view.setUint16(34,16,true);
  text(36,'data'); u32(40,n*2);
  const notes=[0,7,10,14,12,10,5,7,3,7,12,7,2,5,10,5];
  const roots=[0,3,-2,-5];
  const beat=60/bpm;
  const tone=2*Math.PI*220*2**((art-3)/12);
  const samples=new Float32Array(n);
  for(let slot=0;slot<96;slot++) {
    const root=roots[Math.floor(slot/8)%4];
    const note=notes[(slot+art*3)%notes.length];
    const freq=tone*2**(note/12);
    const bass=tone/2*2**(root/12);
    const start=Math.floor(slot*rate*beat/2);
    const level=(.65+.32*Math.sin(1.33*slot+art))*(.7+.3*Math.sin(slot*.27+art));
    for(let i=start;i<Math.min(n,start+rate*beat/2);i++) {
      const t=(i-start)/rate;
      const shape=Math.min(1,t*120,(beat/2-t)*110);
      const envelope=Math.min(1,i/rate*4,(n-i)/rate*2);
      const bell=.32*Math.sin(freq*t)+.06*Math.sin(2.001*freq*t);
      const low=slot%2===0 ? .2*Math.sin(bass*t)*(.65+.35*Math.sin(slot*.31+1.6)) : 0;
      samples[i]=shape*envelope*(level*bell*Math.exp(-6*t)+low*Math.exp(-3*t));
      view.setInt16(44+2*i,Math.round(samples[i]*32767),true);
    }
  }
  return {blob:new Blob([bytes],{type:'audio/wav'}),bars:peaks(samples)};
}
function peaks(samples) {
  const stride=Math.ceil(samples.length/720);
  const out=[];
  for(let i=0; i<samples.length; i+=stride) {
    let high=0;
    for(let j=i; j<Math.min(i+stride,samples.length); j++) high=Math.max(high,Math.abs(samples[j]));
    out.push(high);
  }
  return out;
}

async function inspectFile(blob) {
  if(blob.size>12*1024*1024) throw Error('Выберите файл размером до 12 МБ.');
  const url=URL.createObjectURL(blob);
  const probe=new Audio();
  try {
    await new Promise((resolve,reject)=>{
      probe.preload='metadata';
      probe.onloadedmetadata=resolve;
      probe.onerror=()=>reject(Error('Выберите читаемый аудиофайл WAV или MP3.'));
      probe.src=url;
    });
    if(!Number.isFinite(probe.duration)||probe.duration<=0||probe.duration>300) {
      throw Error('Выберите запись продолжительностью до 5 минут.');
    }
    const decoder=new OfflineAudioContext(1,1,16000);
    const decoded=await decoder.decodeAudioData(await blob.arrayBuffer());
    if(decoded.duration>300) throw Error('Выберите запись продолжительностью до 5 минут.');
    return {duration:decoded.duration,bars:peaks(decoded.getChannelData(0)),blob};
  } finally {
    probe.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
