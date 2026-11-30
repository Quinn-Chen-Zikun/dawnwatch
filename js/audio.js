'use strict';
/* 破晓守望 · 音频层：本地背景音乐与短拟音的加载、解码、混音与生命周期。
   只读取同源 assets/audio/ 下的本地文件，不联网、不上传、不读写任何用户资料。
   音乐与音效复用游戏已有的 AudioContext / 总音量主增益（由 game.js 传入），
   因此静音、总音量、页面隐藏和音频解锁与原有系统保持一致。
   所有异步请求都带令牌与上下文代际校验，过期结果不会开始播放；
   切歌、暂停、战术地图、页面隐藏只调整增益或 source 生命周期，不重复起音。 */
(() => {
 const BASE='assets/audio/';
 const SHOT_FILES=['pulse-1.wav','pulse-2.wav','pulse-3.wav'];
 const SHOT_MAX_ACTIVE=5;
 const SHOT_MIN_GAP=.032;
 const SHOT_MAX_SECONDS=.28;
 const DUCK_FACTOR=.26;
 const MUSIC_FADE_IN=.45;
 const MUSIC_FADE_OUT=.38;
 const musicRequests={menu:0,field:0};

 const state={
  ctx:null,master:null,mixBus:null,musicBus:null,foleyBus:null,limiter:null,
  graphGen:0,
  muted:false,musicVolume:.3,ducked:false,pageHidden:false,
  desired:null,current:null,voice:null,
  buffers:{menu:null,field:null},
  loading:{menu:false,field:false},
  loadState:{menu:'idle',field:'idle'},
  musicVoices:new Set(),shotVoices:new Set(),
  pulses:[],pulseTried:false,pulseLoading:false,pulseFailed:false,pulseLast:-1,
  lastShotAt:-1,fallbackNoise:null,musicStarts:0,pulsesPlayed:0,fallbackPlayed:0
 };

 function clamp01(value) {
  const number=Number(value);
  return Number.isFinite(number)?Math.min(1,Math.max(0,number)):0;
 }
 function musicTarget() {
  let value=state.muted?0:state.musicVolume;
  if(state.ducked) value*=DUCK_FACTOR;
  if(state.pageHidden) value=0;
  return clamp01(value);
 }
 function applyMusicGain(immediate) {
  if(!state.ctx||!state.musicBus) return;
  const now=state.ctx.currentTime,target=musicTarget(),param=state.musicBus.gain;
  try {
   param.cancelScheduledValues(now);
   param.setValueAtTime(param.value,now);
   param.linearRampToValueAtTime(target,now+(immediate?0.03:0.22));
  } catch {}
 }

 /* ---------- 节点清理 ---------- */
 function cleanupVoice(voice) {
  if(!voice||voice.cleaned) return;
  voice.cleaned=true;
  if(voice.timer) {clearTimeout(voice.timer);voice.timer=0;}
  try {voice.source.onended=null;} catch {}
  try {voice.source.disconnect();} catch {}
  try {voice.gain.disconnect();} catch {}
  if(voice.panner) {try {voice.panner.disconnect();} catch {}}
  if(voice.filter) {try {voice.filter.disconnect();} catch {}}
  state.musicVoices.delete(voice);
  state.shotVoices.delete(voice);
  if(state.voice===voice) state.voice=null;
 }
 function retireVoice(voice,now,fade) {
  if(!voice||voice.retiring) return;
  voice.retiring=true;
  try {
   const gain=voice.gain.gain;
   gain.cancelScheduledValues(now);
   gain.setValueAtTime(Math.max(0,gain.value),now);
   gain.linearRampToValueAtTime(0,now+fade);
  } catch {}
  try {voice.source.stop(now+fade+.02);}
  catch {cleanupVoice(voice);return;}
  voice.timer=setTimeout(()=>cleanupVoice(voice),Math.ceil((fade+.2)*1000));
 }
 function fadeOutCurrent() {
  if(state.voice) retireVoice(state.voice,state.ctx?state.ctx.currentTime:0,MUSIC_FADE_OUT);
  state.voice=null;state.current=null;
 }
 function limitMusicVoices() {
  if(state.musicVoices.size<3) return;
  for(const voice of [...state.musicVoices]) {
   if(voice===state.voice) continue;
   try {voice.source.stop();} catch {}
   cleanupVoice(voice);
  }
 }

 /* ---------- 解码与加载 ---------- */
 function decodeBuffer(context,data) {
  return new Promise(resolve=>{
   let settled=false;
   const done=buffer=>{
    if(settled) return;
    settled=true;
    resolve(buffer||null);
   };
   let result=null;
   try {result=context.decodeAudioData(data,done,()=>done(null));}
   catch {done(null);return;}
   if(result&&typeof result.then==='function') result.then(done,()=>done(null));
  });
 }
 function loadBuffer(url) {
  if(!state.ctx||typeof fetch!=='function') return Promise.resolve(null);
  return fetch(url,{cache:'force-cache',credentials:'omit'})
   .then(response=>{
    if(!response||!response.ok) throw new Error('http');
    const type=response.headers&&response.headers.get('content-type')||'';
    if(type.indexOf('text/html')>=0) throw new Error('not-audio');
    return response.arrayBuffer();
   })
   .then(data=>decodeBuffer(state.ctx,data))
   .catch(()=>null);
 }
 let oggSupport=null;
 function supportsOgg() {
  if(oggSupport!==null) return oggSupport;
  try {
   const probe=document.createElement('audio');
   oggSupport=!!(probe.canPlayType('audio/ogg; codecs="vorbis"')||probe.canPlayType('audio/ogg'));
  } catch {oggSupport=false;}
  return oggSupport;
 }
 function musicCandidates(track) {
  /* OGG 优先；浏览器不支持时读取同目录的本地 M4A 替代格式。
     最后再尝试 OGG，兼容 canPlayType 判断保守但 WebAudio 实际可解码的情况。 */
  const ogg=BASE+track+'.ogg',m4a=BASE+track+'.m4a';
  return supportsOgg()?[ogg,m4a]:[m4a,ogg];
 }
 function loadFirstMusic(track,generation) {
  const candidates=musicCandidates(track);
  let index=0;
  const next=()=>{
   if(index>=candidates.length||generation!==state.graphGen) return Promise.resolve(null);
   return loadBuffer(candidates[index++]).then(buffer=>buffer||next());
  };
  return next();
 }
 function loadMusic(track) {
  if(!state.buffers[track]&&state.loading[track]) return state.loading[track];
  if(state.buffers[track]) return Promise.resolve(state.buffers[track]);
  const token=++musicRequests[track],generation=state.graphGen;
  state.loadState[track]='loading';
  const task=loadFirstMusic(track,generation).then(buffer=>{
   if(token!==musicRequests[track]||generation!==state.graphGen) return null;
   if(buffer) {
    state.buffers[track]=buffer;
    state.loadState[track]='loaded';
   } else state.loadState[track]='failed';
   return buffer;
  }).catch(()=>{
   if(token===musicRequests[track]&&generation===state.graphGen)
    state.loadState[track]='failed';
   return null;
  }).finally(()=>{
   if(token===musicRequests[track]) state.loading[track]=false;
   if(generation===state.graphGen&&state.desired===track) startDesired();
  });
  state.loading[track]=task;
  return task;
 }
 function ensurePulses() {
  if(!state.ctx||state.pulseTried||state.pulses.length===SHOT_FILES.length) return;
  state.pulseTried=true;state.pulseLoading=true;
  const generation=state.graphGen;
  const tasks=SHOT_FILES.map((file,index)=>
   loadBuffer(BASE+file).then(buffer=>buffer?{buffer,index}:null)
  );
  Promise.all(tasks).then(results=>{
   if(generation!==state.graphGen) return;
   state.pulses=results.filter(Boolean).sort((a,b)=>a.index-b.index);
   state.pulseFailed=state.pulses.length===0;
  }).catch(()=>{
   if(generation===state.graphGen) state.pulseFailed=true;
  }).finally(()=>{
   if(generation===state.graphGen) state.pulseLoading=false;
  });
 }
 function makeNoise(context,seconds) {
  const length=Math.max(1,Math.ceil(context.sampleRate*seconds));
  const buffer=context.createBuffer(1,length,context.sampleRate);
  const data=buffer.getChannelData(0);
  let last=0;
  for(let i=0;i<length;i++) {
   const white=Math.random()*2-1;
   last=last*.72+white*.28;
   data[i]=(last*.8+white*.2)*(1-i/length);
  }
  return buffer;
 }

 /* ---------- 背景音乐 ---------- */
 function beginTrack(track,buffer) {
  if(!state.ctx||!state.musicBus||!buffer) return false;
  if(state.current===track&&state.voice&&!state.voice.retiring) {
   applyMusicGain();
   return true;
  }
  const now=state.ctx.currentTime;
  if(state.voice) retireVoice(state.voice,now,MUSIC_FADE_OUT);
  limitMusicVoices();
  const gain=state.ctx.createGain(),source=state.ctx.createBufferSource();
  source.buffer=buffer;
  source.loop=true;
  source.connect(gain);gain.connect(state.musicBus);
  gain.gain.setValueAtTime(0,now);
  const voice={source,gain,panner:null,track,retiring:false,cleaned:false,timer:0};
  state.voice=voice;state.current=track;state.musicVoices.add(voice);
  source.onended=()=>cleanupVoice(voice);
  try {source.start(now);state.musicStarts++;}
  catch {state.current=null;cleanupVoice(voice);return false;}
  try {gain.gain.linearRampToValueAtTime(1,now+MUSIC_FADE_IN);}
  catch {gain.gain.value=1;}
  applyMusicGain();
  return true;
 }
 function startDesired() {
  const track=state.desired;
  if(!track) {fadeOutCurrent();return;}
  if(!state.ctx||!state.musicBus) return;
  if(state.current===track&&state.voice&&!state.voice.retiring) {
   applyMusicGain();
   return;
  }
  const buffer=state.buffers[track];
  if(buffer) {beginTrack(track,buffer);return;}
  if(state.loadState[track]==='failed') {fadeOutCurrent();return;}
  if(!state.loading[track]) loadMusic(track);
 }
 function playMusic(track) {
  const next=track==='menu'||track==='field'?track:null;
  if(state.desired===next) {
   if(next) startDesired(); else fadeOutCurrent();
   applyMusicGain();
   return;
  }
  state.desired=next;
  if(!next) fadeOutCurrent();
  else startDesired();
  applyMusicGain();
 }

 /* ---------- 开火短拟音 ---------- */
 function pickPulse() {
  const count=state.pulses.length;
  if(!count) return null;
  let index=Math.floor(Math.random()*count);
  if(count>1&&index===state.pulseLast)
   index=(index+1+Math.floor(Math.random()*(count-1)))%count;
  state.pulseLast=index;
  return state.pulses[index].buffer;
 }
 function cleanupShot(node) {cleanupVoice(node);}
 function playPulse(now) {
  const buffer=pickPulse();
  if(!buffer) {playFallback(now);return;}
  const source=state.ctx.createBufferSource(),gain=state.ctx.createGain();
  const rate=.975+Math.random()*.05;
  source.buffer=buffer;source.playbackRate.value=rate;
  const panner=typeof state.ctx.createStereoPanner==='function'?state.ctx.createStereoPanner():null;
  const volume=.45*(.90+Math.random()*.14);
  source.connect(gain);
  if(panner) {panner.pan.value=(Math.random()*2-1)*.08;gain.connect(panner).connect(state.foleyBus);}
  else gain.connect(state.foleyBus);
  gain.gain.setValueAtTime(.0001,now);
  gain.gain.linearRampToValueAtTime(volume,now+.004);
  gain.gain.linearRampToValueAtTime(.0001,now+.18);
  const node={source,gain,panner,retiring:false,cleaned:false,timer:0};
  state.shotVoices.add(node);
  source.onended=()=>cleanupShot(node);
  const seconds=Math.max(.04,Math.min(buffer.duration/rate,SHOT_MAX_SECONDS));
  try {source.start(now);source.stop(now+seconds);state.pulsesPlayed++;}
  catch {cleanupShot(node);return;}
  node.timer=setTimeout(()=>cleanupShot(node),Math.ceil((seconds+.2)*1000));
 }
 /* 样本缺失或未解码完成时的安全降级：一小段低通噪声，没有振荡器、没有啸声。 */
 function playFallback(now) {
  if(!state.ctx||!state.foleyBus||!state.fallbackNoise) return;
  if(state.shotVoices.size>=SHOT_MAX_ACTIVE) return;
  const source=state.ctx.createBufferSource(),filter=state.ctx.createBiquadFilter(),gain=state.ctx.createGain();
  source.buffer=state.fallbackNoise;
  source.playbackRate.value=.9+Math.random()*.16;
  filter.type='lowpass';
  filter.frequency.value=720+Math.random()*460;
  filter.Q.value=.6;
  const volume=.11*(.85+Math.random()*.3);
  source.connect(filter).connect(gain).connect(state.foleyBus);
  gain.gain.setValueAtTime(.0001,now);
  gain.gain.linearRampToValueAtTime(volume,now+.008);
  gain.gain.linearRampToValueAtTime(.0001,now+.11);
  const node={source,gain,filter,panner:null,retiring:false,cleaned:false,timer:0};
  state.shotVoices.add(node);
  source.onended=()=>cleanupShot(node);
  try {source.start(now);source.stop(now+.14);state.fallbackPlayed++;}
  catch {cleanupShot(node);return;}
  node.timer=setTimeout(()=>cleanupShot(node),340);
 }
 function fire() {
  if(!state.ctx||!state.foleyBus||state.muted||state.ctx.state!=='running') return;
  const now=state.ctx.currentTime;
  if(state.lastShotAt>=0&&now-state.lastShotAt<SHOT_MIN_GAP) return;
  state.lastShotAt=now;
  if(state.shotVoices.size>=SHOT_MAX_ACTIVE) return;
  if(!state.pulses.length) ensurePulses();
  playPulse(now);
 }

 /* ---------- 外部接口 ---------- */
 function attach(context,destination) {
  if(!context||!destination) return false;
  const rebuild=context!==state.ctx||!state.musicBus;
  if(rebuild) {
   for(const voice of [...state.musicVoices]) {try {voice.source.stop();} catch {} cleanupVoice(voice);}
   for(const voice of [...state.shotVoices]) cleanupVoice(voice);
   state.voice=null;state.current=null;
   try {state.musicBus&&state.musicBus.disconnect();} catch {}
   try {state.foleyBus&&state.foleyBus.disconnect();} catch {}
   try {state.mixBus&&state.mixBus.disconnect();} catch {}
   try {state.limiter&&state.limiter.disconnect();} catch {}
   state.ctx=context;state.master=destination;state.graphGen++;
   state.buffers={menu:null,field:null};
   state.loading={menu:false,field:false};
   state.loadState={menu:'idle',field:'idle'};
   state.pulses=[];state.pulseTried=false;state.pulseLoading=false;state.pulseFailed=false;state.pulseLast=-1;
   musicRequests.menu++;musicRequests.field++;
   try {
    state.mixBus=context.createGain();
    state.mixBus.gain.value=1;
    state.musicBus=context.createGain();
    state.musicBus.gain.value=0;
    state.musicBus.connect(state.mixBus);
    state.foleyBus=context.createGain();
    state.foleyBus.gain.value=.9;
    state.foleyBus.connect(state.mixBus);
    if(typeof context.createDynamicsCompressor==='function') {
     state.limiter=context.createDynamicsCompressor();
     state.limiter.threshold.value=-8;
     state.limiter.knee.value=6;
     state.limiter.ratio.value=8;
     state.limiter.attack.value=.004;
     state.limiter.release.value=.2;
     state.mixBus.connect(state.limiter);
     state.limiter.connect(destination);
    } else state.mixBus.connect(destination);
    state.fallbackNoise=makeNoise(context,.2);
   } catch {
    state.musicBus=null;state.foleyBus=null;state.mixBus=null;state.limiter=null;
    return false;
   }
  }
  applyMusicGain(true);
  ensurePulses();
  if(state.desired) startDesired();
  if(context.state!=='running'&&typeof context.resume==='function') {
   try {context.resume().catch(()=>{});} catch {}
  }
  return true;
 }
 function setMuted(value) {
  const next=!!value;
  if(state.muted===next) {applyMusicGain();return;}
  state.muted=next;
  applyMusicGain();
  if(!next&&state.ctx&&state.ctx.state!=='running') {
   try {state.ctx.resume().catch(()=>{});} catch {}
  }
 }
 function setMusicVolume(value) {
  const number=Number(value);
  if(!Number.isFinite(number)) return;
  state.musicVolume=clamp01(number);
  applyMusicGain();
 }
 function setDuck(value) {
  const next=!!value;
  if(state.ducked===next) return;
  state.ducked=next;
  applyMusicGain();
 }
 function debugState() {
  return Object.freeze({
   version:1,
   contextState:state.ctx?state.ctx.state:'none',
   audioUnlocked:!!state.ctx&&state.ctx.state==='running',
   muted:state.muted,
   musicVolume:state.musicVolume,
   masterGain:state.master?state.master.gain.value:null,
   musicGain:state.musicBus?state.musicBus.gain.value:null,
   ducked:state.ducked,
   pageHidden:state.pageHidden,
   music:Object.freeze({
    desired:state.desired,
    current:state.current,
    status:Object.freeze({menu:state.loadState.menu,field:state.loadState.field}),
    loaded:Object.freeze({menu:!!state.buffers.menu,field:!!state.buffers.field}),
    durations:Object.freeze({menu:state.buffers.menu?.duration||0,field:state.buffers.field?.duration||0}),
    starts:state.musicStarts,
    activeNodes:state.musicVoices.size
   }),
   shots:Object.freeze({
    loaded:state.pulses.length,
    total:SHOT_FILES.length,
    loading:state.pulseLoading,
    failed:state.pulseFailed,
    sampled:state.pulsesPlayed,
    fallback:state.fallbackPlayed,
    activeNodes:state.shotVoices.size
   }),
   activeNodes:state.musicVoices.size+state.shotVoices.size
  });
 }

 document.addEventListener('visibilitychange',()=>{
  state.pageHidden=!!document.hidden;
  applyMusicGain();
 },{passive:true});

 window.DawnAudio=Object.freeze({
  attach,playMusic,setMuted,setMusicVolume,setDuck,fire,debugState
 });
 window.DawnwatchAudioDebug=Object.freeze({
  state:debugState,
  snapshot:debugState
 });
})();
