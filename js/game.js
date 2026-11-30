'use strict';
/* 破晓守望 · 玩法层：游戏状态、战斗、队友 AI、剧情推进与界面逻辑 */
applyMap('yard',false);
let mode = 'menu', player, enemies, acidShots, ammo, used, wave, waveTime, spawnQueue, spawnClock, kills, gun;
let reloadTime, cooldown, recoil, muzzle, wounded, hitTime, headshot, step, noticeTime, noticeText;
let firing=false, aimPointer=null, joyId=null, joyX=0, joyY=0, pressed=false, pitch=0;
let frames=0, last=performance.now(), routeClock=0, route=[], lastSpawn=-1, spawnHistory=[], audio=null, noise=null;
let ambience=null, ambientBuffer=null, audioMaster=null;
let alarm=0, lightning=0, nextLightning=600, enemyStepCooldown=0, damageTime=0, damageDir=0;
let grenadeCount=2, grenadeCooldown=0, grenadeLive=[], explosions=[], blast=0, aiming=false;
let meleeCooldown=0, meleeFlash=0, heartbeatClock=0;
let runShots=0, runHits=0, runHeadshots=0, runGrenadeKills=0, runMeleeKills=0, runEliteKills=0, runBossKills=0, runDamage=0;
const specialGate={spitter:0,screamer:0};
/* 0 是合法音量：不能用 `Number(...)||默认值`，否则保存为 0 后刷新会被读回默认。 */
function readUnitSetting(key,fallback) {
 const value=Number(read(key,String(fallback)));
 return Number.isFinite(value)?Math.min(1,Math.max(0,value)):fallback;
}
let muted=read('blackout-muted','0')==='1';
let sensitivity=Math.min(2,Math.max(.5,Number(read('blackout-sens','1'))||1));
let fovScale=Math.min(1.15,Math.max(.85,Number(read('blackout-fov','1'))||1));
let effectsOn=read('blackout-fx','1')!=='0';
let masterVolume=readUnitSetting('blackout-vol',.8);
let musicVolume=readUnitSetting('blackout-music-vol',.3);
let gameMode=read('blackout-mode','standard')==='endless'?'endless':'standard';
/* Jump uses a real vertical offset above floorAt(); the eye follows that
   offset every frame while a separate smoothed base keeps stairs gentle. */
const PLAYER_EYE_HEIGHT=1.35;
const PLAYER_HEADROOM=1.72;
const JUMP_TAKEOFF_SPEED=4.6;
const JUMP_GRAVITY=14;
let depth, rays, focal, sky, floor, eye=PLAYER_EYE_HEIGHT, eyeFloor=0;
let playStyle=read('blackout-style','survival')==='story'?'story':'survival';
let survivalMap=read('blackout-map','yard');
if(!MAPS[survivalMap]) survivalMap='yard';
let storyChapter=Math.max(0,Math.min(4,Number(read('blackout-story-chapter','0'))||0));
let storyProgress=Math.max(0,Math.min(5,Number(read('blackout-story-progress','0'))||0));
if(storyChapter>storyProgress) storyChapter=storyProgress;
const STORY_CHECKPOINT_KEY='blackout-story-checkpoint';
/* 剧情断点只记录“当前解锁章”的下一阶段 index，并严格限制为非终章阶段。 */
function parseStoryCheckpoint(raw) {
 if(typeof raw!=='string'||!raw||raw.length>96) return null;
 let data=null;
 try {data=JSON.parse(raw);} catch {return null;}
 if(!data||typeof data!=='object'||Array.isArray(data)) return null;
 const keys=Object.keys(data);
 if(keys.length!==3||!keys.includes('version')||!keys.includes('chapter')||!keys.includes('act')) return null;
 if(data.version!==1||!Number.isInteger(data.chapter)||!Number.isInteger(data.act)) return null;
 const chapter=STORY_CHAPTERS[data.chapter];
 if(!chapter||data.act<1||data.act>=chapter.acts.length) return null;
 return {chapter:data.chapter,act:data.act};
}
function readStoryCheckpoint() {
 const checkpoint=parseStoryCheckpoint(read(STORY_CHECKPOINT_KEY,''));
 if(!checkpoint||checkpoint.chapter!==storyProgress||storyProgress>=STORY_CHAPTERS.length) return null;
 return checkpoint;
}
function storyCheckpointForChapter(index) {
 const checkpoint=readStoryCheckpoint();
 return checkpoint&&checkpoint.chapter===index?checkpoint:null;
}
function saveStoryCheckpoint(chapterIndex,nextAct) {
 const chapter=STORY_CHAPTERS[chapterIndex];
 if(!chapter||chapterIndex!==storyProgress) return false;
 if(!Number.isInteger(nextAct)||nextAct<1||nextAct>=chapter.acts.length) return false;
 const existing=parseStoryCheckpoint(read(STORY_CHECKPOINT_KEY,''));
 if(existing&&existing.chapter===chapterIndex&&existing.act>=nextAct) return false;
 return save(STORY_CHECKPOINT_KEY,JSON.stringify({version:1,chapter:chapterIndex,act:nextAct}));
}
function clearStoryCheckpoint(chapterIndex) {
 const existing=parseStoryCheckpoint(read(STORY_CHECKPOINT_KEY,''));
 if(!existing||existing.chapter!==chapterIndex) return false;
 const P=globalThis.DawnProfiles;
 let removed=false;
 if(P&&typeof P.removeRaw==='function'&&typeof P.activeKey==='function')
  removed=P.removeRaw(P.activeKey(STORY_CHECKPOINT_KEY));
 if(!removed) save(STORY_CHECKPOINT_KEY,'');
 return true;
}
function storyResumePoint(chapter,nextAct) {
 const radius=.3;
 for(let index=Math.min(nextAct-1,chapter.acts.length-1);index>=0;index--) {
  const act=chapter.acts[index];
  if(!act||!Array.isArray(act.point)) continue;
  const x=Number(act.point[0]),y=Number(act.point[1]);
  if(!Number.isFinite(x)||!Number.isFinite(y)||!fits(x,y,radius)) continue;
  const height=floorAt(x,y);
  if(!Number.isFinite(height)) continue;
  let level=true;
  for(const [dx,dy] of [[-radius,-radius],[radius,-radius],[-radius,radius],[radius,radius]])
   if(Math.abs(floorAt(x+dx,y+dy)-height)>.62) {level=false;break;}
  if(level) return {x,y,act:index};
 }
 return null;
}
let story=null,npcs=[],corpses=[],bloodMotes=[],bloodPools=[],tracers=[];
let dialogueQueue=[],dialogueCurrent=null,modalActionFn=null;
function cell(x,y) {return map[y]?.[x] ?? '#';}
function solid(x,y) {return cell(x,y)!=='.';}
function fits(x,y,r) {
 return !solid(Math.floor(x-r),Math.floor(y-r)) && !solid(Math.floor(x+r),Math.floor(y-r)) &&
        !solid(Math.floor(x-r),Math.floor(y+r)) && !solid(Math.floor(x+r),Math.floor(y+r));
}
function floorAt(x,y) {
 const heights=MAP&&MAP.heights;
 if(!heights) return 0;
 const cx=Math.floor(x),cy=Math.floor(y);
 if(cx<0||cy<0||cx>=columns||cy>=rows) return 0;
 return heights[cy*columns+cx]||0;
}
/* ------------------------------------------------------------
   血迹几何辅助：地面污迹只允许贴在与落点完全相同高度的可行走格内。
   纯函数，便于在控制台直接验证墙前/墙后、角落、楼梯和二层边界。
   ------------------------------------------------------------ */
function bloodFloorAt(x,y) {return floorAt(x,y);}
function bloodCeilingAt(x,y) {
 const ceiling=MAP&&MAP.theme&&MAP.theme.ceiling;
 if(!ceiling||!Number.isFinite(ceiling.height)) return Infinity;
 const hole=MAP.ceilingHole;
 const cx=Math.floor(x),cy=Math.floor(y);
 if(hole&&cx>=hole.x0&&cx<=hole.x1&&cy>=hole.y0&&cy<=hole.y1) return ceiling.height+4.6;
 return ceiling.height;
}
function bloodDecalScan(pool,options) {
 const opts=options||{};
 const solidAt=opts.solid||solid;
 const heightAt=opts.floorAt||floorAt;
 const facilities=opts.facilities||(MAP&&MAP.facilities);
 const colCount=Number.isFinite(opts.columns)?opts.columns:columns;
 const rowCount=Number.isFinite(opts.rows)?opts.rows:rows;
 const result={cells:[],skippedSolid:0,skippedStep:0,skippedEmpty:0};
 if(!pool||!Number.isFinite(pool.x)||!Number.isFinite(pool.y)) return result;
 const radius=Math.max(.05,Number(pool.size)||.4);
 const elev=Number.isFinite(pool.elev)?pool.elev:Number.isFinite(opts.elev)?opts.elev:heightAt(pool.x,pool.y);
 const minX=Math.max(0,Math.floor(pool.x-radius)),maxX=Math.min(colCount-1,Math.floor(pool.x+radius));
 const minZ=Math.max(0,Math.floor(pool.y-radius)),maxZ=Math.min(rowCount-1,Math.floor(pool.y+radius));
 // Only stain cells connected to the actual contact point on the same surface.
 // Diagonally touching cells hidden across a corner must not inherit the decal.
 const canUse=(x,z)=>x>=minX&&x<=maxX&&z>=minZ&&z<=maxZ&&
  !solidAt(x,z)&&!(facilities&&facilities.has(z*colCount+x))&&Math.abs(heightAt(x+.5,z+.5)-elev)<=.03;
 const startX=Math.floor(pool.x),startZ=Math.floor(pool.y),connected=new Set(),queue=[];
 if(canUse(startX,startZ)){connected.add(startZ*colCount+startX);queue.push([startX,startZ]);}
 for(let i=0;i<queue.length;i++){
  const [x,z]=queue[i];
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
   const nx=x+dx,nz=z+dz,key=nz*colCount+nx;
   if(!connected.has(key)&&canUse(nx,nz)){connected.add(key);queue.push([nx,nz]);}
  }
 }

 for(let z=minZ;z<=maxZ;z++) for(let x=minX;x<=maxX;x++) {
  if(solidAt(x,z)||(facilities&&facilities.has(z*colCount+x))) {result.skippedSolid++;continue;}
  const h=heightAt(x+.5,z+.5);
  if(Math.abs(h-elev)>.03) {result.skippedStep++;continue;}
  if(!connected.has(z*colCount+x)) {result.skippedEmpty++;continue;}
  let x0=Math.max(x,pool.x-radius),x1=Math.min(x+1,pool.x+radius);
  let z0=Math.max(z,pool.y-radius),z1=Math.min(z+1,pool.y+radius);
  if(x0>=x1||z0>=z1) {result.skippedEmpty++;continue;}
  /* Keep a hair of clearance from a solid neighbour so the decal plane never
     bleeds onto a wall face or over the lip of a stair. */
  const inset=.0035;
  if(solidAt(x-1,z)) x0+=inset;
  if(solidAt(x+1,z)) x1-=inset;
  if(solidAt(x,z-1)) z0+=inset;
  if(solidAt(x,z+1)) z1-=inset;
  if(x0>=x1||z0>=z1) {result.skippedEmpty++;continue;}
  result.cells.push({x0,x1,z0,z1,h});
 }
 return result;
}
function bloodDecalCells(pool,options) {return bloodDecalScan(pool,options).cells;}
function bloodProbe(x,y) {
 const cx=Math.floor(x),cy=Math.floor(y);
 return Object.freeze({
  x,y,cellX:cx,cellY:cy,tile:cell(cx,cy),solid:solid(cx,cy),
  floor:floorAt(x,y),ceiling:bloodCeilingAt(x,y),
  facility:(MAP&&MAP.facilities&&MAP.facilities.get(cy*columns+cx))||null
 });
}
/* Surface a mote can rest on: normal floor, or the top of a solid cover/entity.
   Keeps particles from sinking into a wall after passing over its top. */
function bloodMoteSurface(x,y) {
 const cx=Math.floor(x),cy=Math.floor(y);
 const base=floorAt(x,y);
 if(cx<0||cy<0||cx>=columns||cy>=rows||!solid(cx,cy)) return base;
 return base+coverHeight(cx,cy);
}
function bloodMoteBlocked(x,y,z,radius) {
 const r=Number.isFinite(radius)?radius:.015;
 if(!Number.isFinite(x)||!Number.isFinite(y)) return true;
 const corners=[[x,y],[x-r,y-r],[x+r,y-r],[x-r,y+r],[x+r,y+r]];
 for(const [px,py] of corners) {
  const cx=Math.floor(px),cy=Math.floor(py);
  if(cx<0||cy<0||cx>=columns||cy>=rows) return true;
  if(!solid(cx,cy)) continue;
  const top=bloodMoteSurface(cx+.5,cy+.5);
  if(!(Number.isFinite(z)&&z>top+.04)) return true;
 }
 /* Even over walkable ground, a mote below the local floor surface would be
    inside the step riser; end the flight instead of clipping into it. */
 return !Number.isFinite(z)||z<floorAt(x,y)+.03;
}
const bloodDebug={decalPools:0,decalQuads:0,decalSolid:0,decalStep:0,motesDrawn:0,
 motesSpawned:0,motesBlocked:0,motesGrounded:0,motesCeiling:0,
 tracersDrawn:0,tracersOccluded:0,fallbackPools:0,fallbackMotes:0,fallbackOccluded:0};
globalThis.DawnwatchBloodGeometry=Object.freeze({
 decalCells:bloodDecalCells,
 auditDecal:bloodDecalScan,
 probe:bloodProbe,
 surfaceHeight:bloodFloorAt,
 moteSurface:bloodMoteSurface,
 ceilingAt:bloodCeilingAt,
 moteBlocked:bloodMoteBlocked
});
globalThis.DawnwatchBloodDebug=Object.freeze({
 snapshot:()=>Object.freeze({...bloodDebug}),
 reset:()=>{for(const key of Object.keys(bloodDebug)) bloodDebug[key]=0;}
});
function move(actor,dx,dy,radius) {
 const base=floorAt(actor.x,actor.y);
 if(fits(actor.x+dx,actor.y,radius)&&Math.abs(floorAt(actor.x+dx,actor.y)-base)<=.62) actor.x+=dx;
 if(fits(actor.x,actor.y+dy,radius)&&Math.abs(floorAt(actor.x,actor.y+dy)-base)<=.62) actor.y+=dy;
}
function ray(x,y,dx,dy,shotSlope=null) {
 let gx=Math.floor(x), gy=Math.floor(y);
 const sx=Math.sign(dx), sy=Math.sign(dy);
 const ax=Math.abs(1/dx), ay=Math.abs(1/dy);
 let tx=dx===0?Infinity:ax*(sx<0?x-gx:gx+1-x);
 let ty=dy===0?Infinity:ay*(sy<0?y-gy:gy+1-y);
 let dist=0,side=0;
 for(let i=0;i<96;i++) {
  if(tx<ty) {dist=tx;tx+=ax;gx+=sx;side=0;} else {dist=ty;ty+=ay;gy+=sy;side=1;}
  if (!solid(gx,gy)) continue;
  if(shotSlope!==null && eye+shotSlope*dist>coverHeight(gx,gy)) continue;
  const pos=side===0?y+dy*dist:x+dx*dist;
  return {dist,side,gx,gy,u:pos-Math.floor(pos),kind:cell(gx,gy)};
 }
 return {dist:80,side:0,gx,gy,u:0,kind:'#'};
}
function visible(x,y,tx,ty) {
 const dx=tx-x,dy=ty-y,dist=Math.hypot(dx,dy);
 return dist<.01 || ray(x,y,dx/dist,dy/dist).dist>dist-.03;
}
function mutuallyVisible(a,b) {
 return visible(a.x,a.y,b.x,b.y)&&visible(b.x,b.y,a.x,a.y);
}
function walkableLine(x,y,tx,ty,radius,stopShort=0) {
 const dx=tx-x,dy=ty-y,distance=Math.hypot(dx,dy);
 if(distance<=stopShort) return true;
 const fraction=(distance-stopShort)/distance;
 const samples=Math.ceil((distance-stopShort)/.19),base=floorAt(x,y);
 for(let i=1;i<=samples;i++) {
  const t=fraction*i/samples;
  if(!fits(x+dx*t,y+dy*t,radius)||Math.abs(floorAt(x+dx*t,y+dy*t)-base)>.62) return false;
 }
 return true;
}
function resize() {
 W.width=Math.min(1040,Math.max(320,Math.round(innerWidth*.81)));
 W.height=Math.round(W.width*innerHeight/innerWidth);
 focal=W.width*.76*fovScale;
 depth=new Float32Array(W.width);
 rays=Array.from({length:W.width},(_,i)=>(i+.5-W.width/2)/focal);
 const theme=MAP.theme;
 sky=ctx.createLinearGradient(0,0,0,W.height*.64);
 sky.addColorStop(0,theme.sky[0]);sky.addColorStop(.56,theme.sky[2]);sky.addColorStop(1,theme.sky[3]);
 floor=ctx.createLinearGradient(0,W.height*.41,0,W.height);
 floor.addColorStop(0,theme.floor[0]);floor.addColorStop(.38,theme.floor[1]);floor.addColorStop(1,theme.floor[2]);
}
addEventListener('resize',resize);resize();
function rng(seed) {
 return () => {seed=Math.imul(1664525,seed)+1013904223|0;return (seed>>>0)/4294967296;};
}
function makeTextures() {
 const result={};
 for(const kind of ['brick','steel','crate']) {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
  const g=canvas.getContext('2d'), random=rng(kind.length*812+kind.charCodeAt(0));
  g.fillStyle={brick:'#353e3b',steel:'#4e4b41',crate:'#544739'}[kind];g.fillRect(0,0,64,64);
  for(let i=0;i<860;i++) {
   const level=random()>.55?210:0;
   g.fillStyle='rgba('+level+','+level+','+level+','+(random()*.22)+')';
   g.fillRect(random()*64,random()*64,1+random()*3,1);
  }
  if(kind==='brick') {
   for(let y=0;y<64;y+=16) {
    g.fillStyle='#232b2a';g.fillRect(0,y,64,2);
    g.fillRect(y%32?14:31,y,2,16);g.fillRect(y%32?47:0,y,2,16);
   }
   g.fillStyle='#7a684d';g.fillRect(0,47,64,3);g.fillStyle='#2d3129';g.fillRect(0,53,64,3);
  } else if(kind==='steel') {
   for(let x=0;x<64;x+=8) {
    g.fillStyle='#6b6554';g.fillRect(x,0,2,64);g.fillStyle='#2a2d27';g.fillRect(x+3,0,2,64);
   }
   g.fillStyle='#a89560';g.fillRect(0,54,64,7);g.fillStyle='#282a22';
   for(let x=2;x<64;x+=14) {g.beginPath();g.moveTo(x,54);g.lineTo(x+5,54);g.lineTo(x+1,61);g.lineTo(x-4,61);g.fill();}
  } else {
   g.strokeStyle='#292a22';g.lineWidth=3;g.strokeRect(2,2,60,60);
   g.strokeStyle='#907b55';g.lineWidth=3;g.beginPath();g.moveTo(6,57);g.lineTo(57,6);g.stroke();
   g.font='700 9px monospace';g.fillStyle='#c2b389';g.fillText('CARGO',17,35);
  }
  result[kind]=canvas;
 }
 return result;
}
const texture=makeTextures();
function polygon(g,points,fill) {
 g.fillStyle=fill;g.beginPath();g.moveTo(points[0],points[1]);
 for(let i=2;i<points.length;i+=2) g.lineTo(points[i],points[i+1]);
 g.closePath();g.fill();
}
function zombieImage(type,phase,flash=false) {
 const canvas=document.createElement('canvas');canvas.width=80;canvas.height=126;
 const g=canvas.getContext('2d'), style=types[type], stride=Math.sin(phase/6*TAU)*7;
 const b=type==='boss'?7:type==='brute'||type==='shield'?4:0;
 g.fillStyle='#171913';g.beginPath();g.ellipse(40,121,28,4,0,0,TAU);g.fill();
 polygon(g,[24-b,72,40,72,36+stride,116,21+stride,119,19+stride,114],'#242724');
 polygon(g,[39,74,54+b,72,58-stride,114,54-stride,120,44-stride,118],'#343630');
 polygon(g,[26-b,32,52+b,32,61+b,48,54+b,79,25-b,82,20-b,52],flash?'#be684e':style.shirt);
 polygon(g,[28,38,37,40,35,73,26,77,24,51],'#ffffff17');
 polygon(g,[21-b,38,14-b,45,9+stride,64,3+stride,69,12+stride,74,23,61,28,47],style.skin);
 polygon(g,[52,40,64+b,45,69-stride,59,76-stride,60,77-stride,68,66-stride,71,57,61],style.skin);
 polygon(g,[29-b,11,43,8,52+b,17,53+b,34,45,43,34,41,25-b,28,25-b,18],'#1e2318');
 polygon(g,[31-b,14,44,12,50+b,20,48+b,34,43,40,34,37,28-b,27],flash?'#df9670':style.skin);
 polygon(g,[28-b,24,37,21,42,24,49+b,21,49+b,28,42,30,36,27,29-b,29],'#292d22');
 g.fillStyle='#ffbb60';g.fillRect(31-b,24,5,2);g.fillRect(44,24,5+b,2);
 g.fillStyle='#34271f';g.fillRect(36,33,10,4);
 g.fillStyle='#beaf7e';g.fillRect(38,33,5,1);
 polygon(g,[31,48,42,46,45,51,37,61,35,72,30,67],'#29251d91');
 g.fillStyle='#a06b46';g.fillRect(44,52,4,8);g.fillRect(24,68,3,7);
 if(type==='shield') {
  polygon(g,[17,47,60,47,60,82,52,91,24,91,17,83],'#303d49');
  g.strokeStyle='#637887';g.lineWidth=2;g.strokeRect(19,49,39,37);
  g.fillStyle='#828d94';g.fillRect(24,57,29,5);
 } else if(type==='spitter') {
  g.fillStyle='#a9bf67';g.fillRect(34,34,14,8);g.fillRect(44,47,5,12);
 } else if(type==='screamer') {
  g.fillStyle='#281719';g.beginPath();g.ellipse(41,34,6,7,0,0,TAU);g.fill();
 } else if(type==='bomber') {
  const glow=g.createRadialGradient(40,58,2,40,58,17);
  glow.addColorStop(0,'#ffe08a');glow.addColorStop(.45,'#e05a32');glow.addColorStop(1,'#54160d00');
  g.fillStyle=glow;g.beginPath();g.ellipse(40,58,17,18,0,0,TAU);g.fill();
  g.fillStyle='#ffcf7a';g.fillRect(37,52,6,4);
 }
 return {canvas,pixels:g.getImageData(0,0,canvas.width,canvas.height).data};
}
const sprites=Object.fromEntries(Object.keys(types).map(type=>[type,Array.from({length:7},(_,frame)=>zombieImage(type,frame%6,frame===6))]));
function makeSupplySprite(body,top,accent,stripe) {
 const canvas=document.createElement('canvas');canvas.width=72;canvas.height=56;
 const g=canvas.getContext('2d');
 g.fillStyle='#161f16';g.fillRect(4,15,64,37);
 g.fillStyle=body;g.fillRect(5,17,62,31);
 polygon(g,[4,15,12,7,59,7,68,15],top);
 g.fillStyle='#232d20';g.fillRect(7,33,59,3);g.fillRect(18,17,4,32);g.fillRect(50,17,4,32);
 g.fillStyle=accent;g.fillRect(30,29,12,3);g.fillRect(34,25,4,11);
 g.fillStyle=stripe;g.fillRect(11,29,3,10);g.fillRect(58,29,3,10);
 return canvas;
}
const supplySprites={
 yard:makeSupplySprite('#435542','#758265','#d8f36d','#adbf82'),
 subway:makeSupplySprite('#42545a','#6d8b91','#89e8ed','#9fc3c8'),
 tunnel:makeSupplySprite('#55472c','#877346','#e9a85f','#c4a15e'),
 hospital:makeSupplySprite('#5d6b64','#92a59b','#ff8575','#b7c7bd'),
 prison:makeSupplySprite('#3f4b3f','#6c7f68','#ffcf7a','#a9b7a0')
};
const usedSupplySprites={};
for(const [key,img] of Object.entries(supplySprites)) {
 const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;
 const g=canvas.getContext('2d');g.filter='saturate(.3) brightness(.55)';g.drawImage(img,0,0);
 usedSupplySprites[key]=canvas;
}
const acidSprite=document.createElement('canvas');
acidSprite.width=acidSprite.height=48;
{
 const g=acidSprite.getContext('2d'),glow=g.createRadialGradient(21,20,1,24,24,23);
 glow.addColorStop(0,'#e0fba3');glow.addColorStop(.34,'#c0e668');glow.addColorStop(.63,'#70a43d');
 glow.addColorStop(1,'#3d681600');
 g.fillStyle=glow;g.fillRect(0,0,48,48);
}
function acidDrawables() {
 return acidShots.map(a=>({x:a.x,y:a.y,base:1.02,height:.27,img:acidSprite,kind:2}));
}
function warningImage(kind) {
 const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
 const g=canvas.getContext('2d'),spitter=kind==='spitter';
 const color=spitter?'#8df06a':'#ff7959',core=spitter?'#e4ffc4':'#ffe0cf';
 g.translate(32,32);
 g.fillStyle=spitter?'#17300fdd':'#3b140fdd';
 g.beginPath();g.arc(0,0,22,0,TAU);g.fill();
 g.strokeStyle=color;g.lineWidth=3;g.beginPath();g.arc(0,0,19,0,TAU);g.stroke();
 g.strokeStyle=core;g.lineWidth=3;g.lineCap='round';g.lineJoin='round';
 if(spitter) {
  g.beginPath();g.moveTo(-9,-7);g.lineTo(0,4);g.lineTo(9,-7);g.stroke();
  g.beginPath();g.moveTo(-9,5);g.lineTo(0,16);g.lineTo(9,5);g.stroke();
 } else {
  g.beginPath();g.moveTo(0,-17);g.lineTo(16,13);g.lineTo(-16,13);g.closePath();g.stroke();
  g.fillStyle=core;g.fillRect(-2.2,-6,4.4,11);
  g.beginPath();g.arc(0,10,2.3,0,TAU);g.fill();
 }
 return canvas;
}
const warningImages={spitter:warningImage('spitter'),screamer:warningImage('screamer')};
function warningDrawables(source) {
 const out=[];
 for(const z of source) {
  if(!(z.specialWindup>0)||!visible(player.x,player.y,z.x,z.y)) continue;
  const img=warningImages[z.type];
  if(!img) continue;
  const pulse=.90+.10*Math.sin(frames*.55+z.x*1.7+z.y*2.3);
  out.push({x:z.x,y:z.y,base:types[z.type].height+.07,height:.42*pulse,img,kind:2});
 }
 return out;
}
function zombieFrame(z,advance=0) {
 return sprites[z.type][z.flash>0?6:Math.floor(z.anim+advance)%6];
}
function setNotice(message,time=1.9) {noticeText=message;noticeTime=time;}
function hitFeedback(critical,killed,armored=false,elite=false,boss=false) {
 if(!critical&&!killed&&!armored) return;
 const feed=$('feed'),ring=$('killRing');
 feed.textContent=killed?(boss?'首领击倒':elite?'精英击倒':critical?'爆头 · 击倒':'击倒'):armored?'盾牌挡弹':'爆头';
 if(killed&&boss) tone(66,.85,'sawtooth',.18,28);
 feed.className=critical||elite?'head':armored?'armor':'';
 if(killed) feed.classList.add('kill');
 void feed.offsetWidth;feed.classList.add('show');
 if(killed) {
  ring.className=critical?'head':'';
  void ring.offsetWidth;ring.classList.add('show');
 }
}
function initAmmo() {
 ammo={};
 for(const def of ownedWeapons()) {
  const stats=gunStats(def);
  ammo[def.id]={mag:stats.capacity,reserve:stats.startReserve};
 }
}
/* ------------------------------------------------------------
   玩家跳跃：脚部世界高度 = floorAt() + jumpHeight。水平移动仍完全
   复用 move()/fits()，因此跳跃不会穿墙、越过不可通行格或改变剧情
   检查点判定；竖直方向只受 dt 积分和当前格天花板限制。
   ------------------------------------------------------------ */
function jumpRoom(x,y,ground) {
 const ceiling=bloodCeilingAt(x,y);
 if(!Number.isFinite(ceiling)) return Infinity;
 return Math.max(0,ceiling-PLAYER_HEADROOM-ground);
}
function resetPlayerVertical() {
 if(!player) return;
 const ground=floorAt(player.x,player.y);
 player.jumpHeight=0;player.verticalVelocity=0;player.grounded=true;
 player.footHeight=ground;player.jumpCount=0;
 eyeFloor=ground;eye=PLAYER_EYE_HEIGHT+ground;
}
function jump() {
 if(mode!=='play'||!player||player.hp<=0||!player.grounded) return false;
 const ground=floorAt(player.x,player.y),room=jumpRoom(player.x,player.y,ground);
 if(!(room>.01)) return false;
 player.grounded=false;
 player.verticalVelocity=Math.min(JUMP_TAKEOFF_SPEED,Math.sqrt(2*JUMP_GRAVITY*room));
 player.jumpHeight=Math.max(player.jumpHeight,.001);
 player.jumpCount=(player.jumpCount||0)+1;
 return true;
}
function updatePlayerVertical(dt) {
 if(!player) return;
 const ground=floorAt(player.x,player.y);
 if(player.grounded) {
  player.jumpHeight=0;player.verticalVelocity=0;
 } else {
  player.verticalVelocity-=JUMP_GRAVITY*dt;
  player.jumpHeight+=player.verticalVelocity*dt;
  const room=jumpRoom(player.x,player.y,ground);
  if(player.jumpHeight>room) {
   player.jumpHeight=room;
   if(player.verticalVelocity>0) player.verticalVelocity=0;
  }
  if(player.jumpHeight<=0) {
   player.jumpHeight=0;player.verticalVelocity=0;player.grounded=true;
  }
 }
 player.footHeight=ground+player.jumpHeight;
 /* Stairs keep their original smoothed rise; the jump part is applied
    directly so eye height visibly follows the physical offset. */
 eyeFloor+=(ground-eyeFloor)*(1-Math.exp(-dt*11));
 eye=eyeFloor+PLAYER_EYE_HEIGHT+player.jumpHeight;
}
globalThis.DawnwatchJumpDebug=Object.freeze({
 constants:Object.freeze({eyeHeight:PLAYER_EYE_HEIGHT,headroom:PLAYER_HEADROOM,takeoff:JUMP_TAKEOFF_SPEED,gravity:JUMP_GRAVITY}),
 state:()=>{
  if(!player) return null;
  const ground=floorAt(player.x,player.y);
  return Object.freeze({
   eye,eyeFloor,ground,ceiling:bloodCeilingAt(player.x,player.y),
   jumpHeight:player.jumpHeight,verticalVelocity:player.verticalVelocity,
   grounded:player.grounded,footHeight:player.footHeight,
   jumpCount:player.jumpCount,headroom:jumpRoom(player.x,player.y,ground)
  });
 }
});
function reset() {
 player={...worldStart,hp:100};resetPlayerVertical();
 enemies=[];acidShots=[];initAmmo();
 npcs=[];corpses=[];bloodMotes=[];bloodPools=[];tracers=[];dialogueQueue=[];dialogueCurrent=null;story=null;
 used=supplies.map(()=>0);wave=0;waveTime=0;spawnQueue=[];spawnClock=0;kills=0;gun=0;runCredits=0;
 reloadTime=cooldown=recoil=muzzle=wounded=hitTime=step=noticeTime=pitch=routeClock=0;
 noticeText='';headshot=false;route=[];lastSpawn=-1;spawnHistory=[];
 specialGate.spitter=specialGate.screamer=enemyStepCooldown=0;damageTime=0;damageDir=0;
 grenadeCount=grenadeStartCount();grenadeCooldown=0;grenadeLive.length=0;explosions.length=0;blast=0;meleeCooldown=0;meleeFlash=0;heartbeatClock=0;setAiming(false);
 runShots=runHits=runHeadshots=runGrenadeKills=runMeleeKills=runEliteKills=runBossKills=runDamage=0;
}
reset();
function setMode(next) {
 mode=next;document.body.classList.toggle('playing',mode==='play');
 document.body.classList.toggle('storyplay',mode==='play'&&!!story);
 if(mode!=='play') setAiming(false);
 if(mode==='menu'||mode==='over') stopAmbience();
 $('menu').hidden=mode!=='menu';$('hud').hidden=mode!=='play';
 $('storyHud').hidden=mode!=='play'||!story;
 $('touch').hidden=mode!=='play'||!mobile;
 $('modal').hidden=mode==='menu'||mode==='play'||mode==='map';
 $('tactical').hidden=mode!=='map';
 if(mode!=='play') {
  $('feed').className='';$('killRing').className='';
  keys.clear();firing=false;aimPointer=null;joyId=null;joyX=joyY=0;
  $('subtitle').classList.remove('show');dialogueCurrent=null;dialogueQueue.length=0;
  $('stick').firstElementChild.style.transform='none';
  if(document.pointerLockElement===W) {pressed=false;document.exitPointerLock();}
 }
 if(mode==='menu') syncMenu();
 syncMusicForMode();
}
function storyStartLabel(index) {
 const chapter=STORY_CHAPTERS[index];
 if(!chapter) return '开始战役';
 if(index<storyProgress) return '重玩本章 · '+chapter.code;
 const checkpoint=storyCheckpointForChapter(index);
 if(checkpoint) return '继续检查点 · '+chapter.code+' · 阶段 '+(checkpoint.act+1);
 if(index>storyProgress) return '章节未解锁';
 return '开始战役 · '+chapter.code;
}
const wideStoryMenu=matchMedia('(min-width: 1000px) and (min-height: 560px)');
function syncStoryDock() {
 const menu=$('menu'),panel=$('storyOptions'),dock=$('storyDock');
 const campaign=playStyle==='story',docked=campaign&&wideStoryMenu.matches;
 menu.classList.toggle('campaignMenu',campaign);
 menu.classList.toggle('campaignDocked',docked);
 dock.hidden=!docked;
 if(docked&&panel.parentElement!==dock) dock.appendChild(panel);
 else if(!docked&&panel.parentElement===dock) {
  const utility=menu.querySelector('.utilityBar');
  utility.parentElement.insertBefore(panel,utility);
 }
}
function syncMenu() {
 const def=MAPS[selectedMap],storyMode=playStyle==='story',chapter=STORY_CHAPTERS[storyChapter];
 syncStoryDock();
 $('survivalOptions').hidden=storyMode;
 $('storyOptions').hidden=!storyMode;
 $('styleSurvival').classList.toggle('active',!storyMode);
 $('styleStory').classList.toggle('active',storyMode);
 $('styleSurvival').setAttribute('aria-pressed',String(!storyMode));
 $('styleStory').setAttribute('aria-pressed',String(storyMode));
 $('start').innerHTML=storyMode?(storyStartLabel(storyChapter)+' <span aria-hidden="true">↗</span>'):'进入隔离区 <span aria-hidden="true">↗</span>';
 $('menuKicker').textContent=storyMode?'剧情战役 / STORY CAMPAIGN · 三人小队':'单人生存 / ZOMBIE SURVIVAL';
 $('menuBlurb').textContent=storyMode?'破晓前最后三小时。带着老秦、林夏和小七穿过封锁区，把感染样本送到北岭大桥的撤离车队。':def.blurb;
 $('sceneTagline').textContent=def.tagline;
 $('sectorTag').textContent=storyMode?(chapter.place+' / '+columns+' × '+rows):def.code+' / '+columns+' × '+rows;
 $('sectorName').textContent=storyMode?chapter.title:def.name;
 $('footSector').textContent=storyMode?('CAMPAIGN · '+chapter.place):(def.name+' · 南侧通往'+ANNEXES[selectedMap].name);
 $('best').textContent=storyMode?('战役进度 / '+storyProgress+' / '+STORY_CHAPTERS.length+' 章'):(best?'最佳纪录 / 通过 '+best+' 波':'最佳纪录 / —');
 renderStoryOptions();
 $('menuCredits').textContent='₡ '+credits;
 $('modeStandard').classList.toggle('active',gameMode==='standard');
 $('modeEndless').classList.toggle('active',gameMode==='endless');
 $('modeStandard').setAttribute('aria-pressed',String(gameMode==='standard'));
 $('modeEndless').setAttribute('aria-pressed',String(gameMode==='endless'));
 for(const button of document.querySelectorAll('.mapChoice')) {
  const on=button.dataset.map===selectedMap;
  button.classList.toggle('active',on);
  button.setAttribute('aria-pressed',String(on));
 }
}
function buyWeapon(id) {
 const def=WEAPON_BY_ID[id];
 if(!def||armory.owned.includes(id)||credits<def.price) return;
 credits-=def.price;armory.owned.push(id);armory.credits=credits;ensureWeaponState(id);saveArmory();
 shopWeapon=id;tone(420,.16,'triangle',.09,690);renderArmory();syncMenu();
}
function buyUpgrade(id,key) {
 const def=UPGRADE_DEFS[key];if(!def||!armory.owned.includes(id)) return;
 const level=upgradesOf(id)[key];if(level>=def.max) return;
 const cost=upgradeCost(id,key);if(credits<cost) return;
 credits-=cost;armory.credits=credits;upgradesOf(id)[key]=level+1;saveArmory();
 tone(500,.13,'triangle',.08,760);renderArmory();syncMenu();
}
function buyEquipment(key) {
 const def=EQUIPMENT_DEFS[key];if(!def) return;
 const level=equipmentLevel(key);if(level>=def.max) return;
 const cost=equipmentCost(key);if(credits<cost) return;
 credits-=cost;armory.credits=credits;armory.equipment[key]=level+1;saveArmory();
 tone(460,.14,'triangle',.08,700);renderArmory();syncMenu();
}
function buyOrEquipSkin(id,key) {
 if(!armory.owned.includes(id)||!SKINS[key]) return;
 const state=armory.weapons[id];
 if(!state.skins.includes(key)) {
  const cost=SKINS[key].price;if(credits<cost) return;
  credits-=cost;armory.credits=credits;state.skins.push(key);
 }
 state.skin=key;saveArmory();tone(540,.12,'triangle',.07,820);renderArmory();syncMenu();
}
function renderArmory() {
 if(!WEAPON_BY_ID[shopWeapon]) shopWeapon='rifle';
 $('armoryCredits').textContent='₡ '+credits;
 const tabs=$('weaponTabs');tabs.innerHTML='';
 for(const def of WEAPONS) {
  const owned=armory.owned.includes(def.id);
  const button=document.createElement('button');
  button.className='weaponTab'+(def.id===shopWeapon?' active':'')+(owned?'':' locked');
  button.type='button';button.setAttribute('role','tab');
  button.innerHTML=`<b>${def.short}</b><small>${owned?'已拥有':'₡ '+def.price}</small>`;
  button.onclick=()=>{shopWeapon=def.id;renderArmory();};
  tabs.appendChild(button);
 }
 const def=WEAPON_BY_ID[shopWeapon]||WEAPONS[0],owned=armory.owned.includes(def.id);
 const stats=gunStats(def),up=upgradesOf(def.id),skin=skinOf(def.id);
 const detail=$('weaponDetail');
 const upgradeRows=Object.entries(UPGRADE_DEFS).map(([key,u])=>{
  const level=up[key],max=level>=u.max,cost=upgradeCost(def.id,key);
  return `<div class="upgradeRow"><span>${u.name} · ${u.effect}</span><span class="pips">${Array.from({length:u.max},(_,i)=>`<i class="${i<level?'on':''}"></i>`).join('')}</span><button type="button" data-up="${key}" ${!owned||max||credits<cost?'disabled':''}>${max?'满级':'₡ '+cost}</button></div>`;
 }).join('');
 const equipRows=Object.entries(EQUIPMENT_DEFS).map(([key,u])=>{
  const level=equipmentLevel(key),max=level>=u.max,cost=equipmentCost(key);
  return `<div class="upgradeRow"><span>${u.name} · ${u.effect}</span><span class="pips">${Array.from({length:u.max},(_,i)=>`<i class="${i<level?'on':''}"></i>`).join('')}</span><button type="button" data-equip="${key}" ${max||credits<cost?'disabled':''}>${max?'满级':'₡ '+cost}</button></div>`;
 }).join('');
 const skins=Object.entries(SKINS).map(([key,s])=>{
  const has=armory.weapons[def.id].skins.includes(key),equipped=armory.weapons[def.id].skin===key;
  return `<button type="button" class="skinSwatch${equipped?' active':''}" data-skin="${key}" ${!owned||(!has&&credits<s.price)?'disabled':''}><i style="background:${s.body};box-shadow:inset 0 0 0 4px ${s.accent}"></i>${s.name}${!has?`<small>₡ ${s.price}</small>`:equipped?'<small>使用中</small>':''}</button>`;
 }).join('');
 detail.innerHTML=`
  <div class="weaponCard">
   <h3>${def.name}</h3>
   <p class="tagline">${def.desc}</p>
   <div class="statGrid">
    <div>${stats.pellets>1?'每弹丸伤害':'单发伤害'}<b>${stats.damage.toFixed(0)}</b></div>
    <div>单发总伤害<b>${(stats.damage*stats.pellets).toFixed(0)}</b></div>
    <div>弹匣容量<b>${stats.capacity}</b></div>
    <div>理论射速<b>${Math.round(60/stats.delay)}/分</b></div>
    <div>装填时间<b>${stats.reload.toFixed(2)}s</b></div>
    <div>弹丸数<b>${stats.pellets}</b></div>
    <div>基础扩散<b>${(stats.spread*180/Math.PI).toFixed(1)}°</b></div>
   </div>
   ${owned?`<p class="tagline" style="margin-top:10px">当前涂装：${skin.name}。配件等级会直接改变武器数值，并在枪身上显示瞄具、握把和扩容弹匣。</p>`:`<button type="button" class="primary buyWide" data-buy="${def.id}" ${credits<def.price?'disabled':''}>购买 ${def.name} · ₡ ${def.price}</button>`}
  </div>
  <div class="weaponCard">
   <h3>配件升级</h3>
   <div class="upgradeList">${owned?upgradeRows:'<p class="tagline">购买武器后解锁伤害、弹匣、装填与稳定四类配件。</p>'}</div>
   <h3 style="margin-top:15px">涂装</h3>
   <div class="skinList">${owned?skins:'<p class="tagline">购买武器后可用军费解锁制式、都市迷彩、余烬、极地和霓虹涂装。</p>'}</div>
  </div>
  <div class="weaponCard equipCard"><h3>装备升级</h3><div class="upgradeList">${equipRows}</div><p class="tagline" style="margin-top:10px">装备升级对所有武器生效：更多手雷、更高爆炸伤害和更低受到伤害。</p></div>`;
 detail.querySelectorAll('[data-buy]').forEach(button=>button.onclick=()=>buyWeapon(button.dataset.buy));
 detail.querySelectorAll('[data-up]').forEach(button=>button.onclick=()=>buyUpgrade(def.id,button.dataset.up));
 detail.querySelectorAll('[data-skin]').forEach(button=>button.onclick=()=>buyOrEquipSkin(def.id,button.dataset.skin));
 detail.querySelectorAll('[data-equip]').forEach(button=>button.onclick=()=>buyEquipment(button.dataset.equip));
}
function setGameMode(mode) {
 gameMode=mode==='endless'?'endless':'standard';
 save('blackout-mode',gameMode);syncMenu();
 tone(300,.1,'triangle',.05,460);
}
function selectPlayStyle(style) {
 const next=style==='story'?'story':'survival';
 if(next===playStyle) return;
 playStyle=next;save('blackout-style',playStyle);
 applyMap(playStyle==='story'?STORY_CHAPTERS[storyChapter].map:survivalMap,true);
 tone(300,.11,'triangle',.05,470);
}
function selectStoryChapter(index) {
 if(index<0||index>storyProgress||index>=STORY_CHAPTERS.length||index===storyChapter) return;
 storyChapter=index;save('blackout-story-chapter',storyChapter);
 applyMap(STORY_CHAPTERS[index].map,true);
 tone(340,.1,'triangle',.05,500);
}
function storyChapterState(index) {
 if(index<storyProgress) return {key:'cleared',label:'已通过'};
 if(index>storyProgress) return {key:'locked',label:'未解锁'};
 return storyCheckpointForChapter(index)?{key:'active',label:'进行中'}:{key:'ready',label:'待开始'};
}
function renderStoryOptions() {
 const list=$('chapterList');
 if(!list) return;
 const active=document.activeElement;
 const focusIndex=active&&list.contains(active)&&active.dataset.chapter!==undefined
  ?Number(active.dataset.chapter):null;
 const total=STORY_CHAPTERS.length;
 list.innerHTML=STORY_CHAPTERS.map((chapter,index)=>{
  const state=storyChapterState(index),unlocked=state.key!=='locked';
  return '<button type="button" class="chapterChoice'+(index===storyChapter?' active':'')+(unlocked?'':' locked')+'" data-chapter="'+index+'" data-state="'+state.key+'" aria-pressed="'+String(index===storyChapter)+'" '+(unlocked?'':'disabled')+'><small>'+chapter.code+'</small><b>'+chapter.title+'</b><i>'+state.label+'</i></button>';
 }).join('');
 list.querySelectorAll('[data-chapter]').forEach(button=>button.onclick=()=>{
  if(mode==='menu') selectStoryChapter(Number(button.dataset.chapter));
 });
 if(focusIndex!==null) {
  const focused=list.querySelector('[data-chapter="'+focusIndex+'"]');
  if(focused&&!focused.disabled) focused.focus({preventScroll:true});
 }
 const chapter=STORY_CHAPTERS[storyChapter];
 if(!chapter) return;
 const cleared=storyChapter<storyProgress;
 const checkpoint=cleared?null:storyCheckpointForChapter(storyChapter);
 const nextAct=cleared?chapter.acts.length:(checkpoint?checkpoint.act:0);
 const state=storyChapterState(storyChapter);
 $('storyTotalText').textContent=storyProgress+' / '+total+' 章';
 $('storyTotalFill').style.width=(storyProgress/total*100)+'%';
 $('storyChapterCount').textContent=String(total).padStart(2,'0');
 $('storyChapterPlace').textContent=chapter.place;
 $('storyChapterTitle').textContent=chapter.code+' · '+chapter.title;
 $('storyChapterBrief').textContent=chapter.brief;
 $('storyChapterProgress').textContent='已确认 '+nextAct+' / '+chapter.acts.length+' 阶段';
 const stateTag=$('storyChapterState');
 stateTag.textContent=state.label;
 stateTag.dataset.state=state.key;
 const stageList=$('storyStageList');
 stageList.innerHTML=chapter.acts.map((act,index)=>{
  const stageState=index<nextAct?'confirmed':(index===nextAct&&!cleared?'next':'later');
  const stageLabel=stageState==='confirmed'?'已确认':stageState==='next'?'下一个':'之后';
  return '<li class="stageItem '+stageState+'" '+(stageState==='next'?'aria-current="step"':'')+'><span class="stageIndex" aria-hidden="true">'+String(index+1).padStart(2,'0')+'</span><span class="stageName">'+act.label+'</span><span class="stageState">'+stageLabel+'</span></li>';
 }).join('');
 const restart=$('storyRestart');
 if(restart) {
  const canRestart=cleared||!!checkpoint;
  restart.disabled=!canRestart;
  restart.title=canRestart?('从「'+chapter.title+'」开头重新进入，不会降低已保存的检查点。'):'本章还没有可重玩的检查点。';
 }
}
function selectMap(id) {
 if(!MAPS[id]||id===selectedMap) return;
 survivalMap=id;save('blackout-map',id);
 applyMap(id,true);
 tone(320,.09,'triangle',.045,470);
}
function setAiming(on) {
 if(mode!=='play') on=false;
 aiming=on;document.body.classList.toggle('aiming',on);
}
function lockAim() {
 if(mobile || document.pointerLockElement===W || !W.requestPointerLock) return;
 try {W.requestPointerLock()?.catch(()=>{});} catch {}
}
function start() {
 if(playStyle==='story'){startStory(storyChapter);return;}
 reset();setMode('play');activateAudio();startAmbience();nextWave();lockAim();
}

function say(who,line,time=4.2) {
 if(!line) return;
 dialogueQueue.push({who,line,time});
 if(!dialogueCurrent) nextDialogue();
}
function nextDialogue() {
 dialogueCurrent=dialogueQueue.shift()||null;
 const box=$('subtitle');
 if(!dialogueCurrent) {box.classList.remove('show');return;}
 const names={qin:'老秦',lin:'林夏',qi:'小七',narr:'· 记录 ·',radio:'撤离车队'};
 $('subSpeaker').textContent=names[dialogueCurrent.who]||'';
 $('subLine').textContent=dialogueCurrent.line;
 box.classList.toggle('narr',dialogueCurrent.who==='narr'||dialogueCurrent.who==='radio');
 box.classList.add('show');
 dialogueCurrent.t=dialogueCurrent.time;
}
function updateDialogue(dt) {
 if(!dialogueCurrent) {if(dialogueQueue.length) nextDialogue(); return;}
 dialogueCurrent.t-=dt;
 if(dialogueCurrent.t<=0) nextDialogue();
}
function spawnSquad() {
 story.squadTrail={x:player.x,y:player.y,angle:player.angle,revision:0};
 story.playerMotion={x:player.x,y:player.y,speed:0,still:0};
 npcs=[];
 for(const [index,squad] of STORY_SQUAD.entries()) {
  const n={friendly:true,type:'walker',kind:{height:squad.height},squad,squadIndex:index,
   x:player.x,y:player.y,yaw:player.angle,anim:Math.random()*6,flash:0,
   hp:120,maxHp:120,downed:false,downT:0,downDir:0,revive:0,
   fireCd:.7+Math.random()*.9,hurtCd:0,barkCd:16+Math.random()*10,muzzle:0,
   sceneCd:9+index*5,yieldPoint:null,yieldCooldown:0,
   yieldSafeAt:{x:player.x,y:player.y},
   intent:npcNewIntent(index,squad.id),
   sideBias:index===1?-1:1,formationRevision:-1};
  const point=npcAnchor(n,story.squadTrail,true);
  if(point) {n.x=point.x;n.y=point.y;n.anchor=point;n.formationRevision=0;}
  npcs.push(n);
 }
}
function storyEnemyType(chapter) {
 const pools=[
  ['walker','walker','runner'],
  ['walker','runner','runner','shield'],
  ['walker','runner','shield','spitter','bomber'],
  ['walker','runner','shield','spitter','bomber','brute','screamer'],
  ['runner','shield','spitter','bomber','brute','screamer']
 ];
 const pool=pools[clamp(chapter,0,pools.length-1)];
 return pool[Math.floor(Math.random()*pool.length)];
}
function spawnAt(type,x,y,elite=false) {
 const boss=type==='boss',profile=boss?(BOSS_PROFILES[selectedMap]||BOSS_PROFILES.yard):null;
 const hp=boss?profile.hp:(types[type].hp+Math.max(wave-3,0)*5)*(elite?1.8:1);
 enemies.push({type,x,y,hp,maxHp:hp,attack:.55,anim:Math.random()*6,flash:0,tint:(Math.random()*2-1)*.07,
  specialCooldown:1.2+Math.random()*.8,specialWindup:0,specialAim:null,rage:0,elite,boss,
  bossName:boss?profile.name:null,damageScale:boss?profile.damage/34:elite?1.3:1,
  speedScale:boss?profile.speed/.72:elite?1.1:1});
 if(boss) {setNotice(profile.name+' 出现',2.8);tone(62,.9,'sawtooth',.15,28);}
}

/* ------------------------------------------------------------
   剧情导航：75×75 网格 BFS，沿可走地面且高度差 ≤ .62，
   与移动/感染者使用的旧通行规则一致（因此会自动经过楼梯与二层）。
   只在检查点切换、玩家偏离路线或定期校验时重算，不逐帧全图搜索。
   ------------------------------------------------------------ */
function navCellOk(x,y) {
 return x>0&&y>0&&x<columns-1&&y<rows-1&&!solid(x,y);
}
function navCellHeight(x,y) {return floorAt(x+.5,y+.5);}
function navFindStart(x,y) {
 const cx=clamp(Math.floor(x),1,columns-2),cy=clamp(Math.floor(y),1,rows-2);
 if(navCellOk(cx,cy)) return {x:cx,y:cy};
 for(let r=1;r<=2;r++) for(let dy=-r;dy<=r;dy++) for(let dx=-r;dx<=r;dx++) {
  if(Math.max(Math.abs(dx),Math.abs(dy))!==r) continue;
  const nx=cx+dx,ny=cy+dy;
  if(navCellOk(nx,ny)) return {x:nx,y:ny};
 }
 return null;
}
function navFindGoal(x,y) {
 const gx=clamp(Math.floor(x),1,columns-2),gy=clamp(Math.floor(y),1,rows-2);
 const targetH=floorAt(x,y);
 if(navCellOk(gx,gy)&&Math.abs(navCellHeight(gx,gy)-targetH)<=.7) return {x:gx,y:gy};
 let best=null,bestScore=Infinity;
 for(let r=1;r<=5;r++) for(let dy=-r;dy<=r;dy++) for(let dx=-r;dx<=r;dx++) {
  if(Math.max(Math.abs(dx),Math.abs(dy))!==r) continue;
  const nx=gx+dx,ny=gy+dy;
  if(!navCellOk(nx,ny)) continue;
  const score=Math.hypot(dx,dy)+Math.abs(navCellHeight(nx,ny)-targetH)*2;
  if(score<bestScore) {bestScore=score;best={x:nx,y:ny};}
 }
 return best;
}
function navBuildPath(fromX,fromY,toX,toY) {
 const start=navFindStart(fromX,fromY),goal=navFindGoal(toX,toY);
 if(!start||!goal) return null;
 const total=columns*rows,startIdx=start.y*columns+start.x,goalIdx=goal.y*columns+goal.x;
 const originalOk=goal.x===Math.floor(toX)&&goal.y===Math.floor(toY)&&fits(toX,toY,.23);
 const prev=new Int32Array(total).fill(-1),queue=new Int32Array(total);
 prev[startIdx]=startIdx;queue[0]=startIdx;
 const goalH=navCellHeight(goal.x,goal.y);
 let head=0,tail=1,found=startIdx===goalIdx?startIdx:-1,best=startIdx,bestScore=Infinity,near=startIdx,nearScore=Infinity;
 while(head<tail&&found<0) {
  const at=queue[head++],x=at%columns,y=(at/columns)|0,h0=navCellHeight(x,y);
  const score=Math.hypot(x-goal.x,y-goal.y);
  if(score<nearScore) {nearScore=score;near=at;}
  if(Math.abs(h0-goalH)<=.62&&score<bestScore) {bestScore=score;best=at;}
  for(const [nx,ny] of [[x+1,y],[x-1,y],[x,y+1],[x,y-1]]) {
   if(!navCellOk(nx,ny))continue;
   const ni=ny*columns+nx;if(prev[ni]!==-1||Math.abs(navCellHeight(nx,ny)-h0)>.62)continue;
   prev[ni]=at;queue[tail++]=ni;if(ni===goalIdx){found=ni;break;}
  }
 }
 const end=found>=0?found:bestScore<Infinity?best:near,recovered=found<0||!originalOk;
 const endPoint=found>=0&&originalOk?{x:toX,y:toY}:{x:(end%columns)+.5,y:((end/columns)|0)+.5};
 const raw=[];let at=end,guard=0;
 while(guard++<=total) {
  raw.push({x:(at%columns)+.5,y:((at/columns)|0)+.5});
  if(at===startIdx)break;at=prev[at];if(at<0)return null;
 }
 raw.reverse();
 if(Math.hypot(raw.at(-1).x-endPoint.x,raw.at(-1).y-endPoint.y)>.01)raw.push(endPoint);
 // Keep the last reachable point before a turn, never the first blocked point.
 // Limit the look-ahead to a local section so the guidance remains responsive.
 const path=[];let anchor={x:fromX,y:fromY},index=0;
 while(index<raw.length) {
  let bestIndex=-1;
  for(let j=index;j<Math.min(raw.length,index+7);j++){
   const q=raw[j];
   if(!walkableLine(anchor.x,anchor.y,q.x,q.y,.23))break;
   bestIndex=j;
  }
  if(bestIndex<0)return null;
  const q=raw[bestIndex];if(Math.hypot(anchor.x-q.x,anchor.y-q.y)>.025)path.push(q);
  anchor=q;index=bestIndex+1;
 }
 if(!path.length)path.push(endPoint);
 let length=0,px=fromX,py=fromY;
 for(const q of path){length+=Math.hypot(q.x-px,q.y-py);px=q.x;py=q.y;}
 return {path,goal:endPoint,recovered,length};
}
function storyNavTarget() {
 if(!story) return null;
 const chapter=STORY_CHAPTERS[story.chapter],act=chapter&&chapter.acts[story.act];
 if(!act||!act.point) return null;
 return story.navGoal||{x:act.point[0],y:act.point[1]};
}
function storyNavGuidePoint() {
 const target=storyNavTarget();
 if(!target) return null;
 const nav=story.nav;
 if(nav&&!nav.failed&&nav.path&&nav.path.length) {
  let i=Math.min(nav.cursor||0,nav.path.length-1);
  const last=nav.path.length-1;
  while(i<last&&Math.hypot(player.x-nav.path[i].x,player.y-nav.path[i].y)<1.0&&walkableLine(player.x,player.y,nav.path[i+1].x,nav.path[i+1].y,.23)) i++;
  return nav.path[i];
 }
 return target;
}
function updateStoryNav(dt) {
 if(!story) return;
 story.navClock=Math.max(0,(story.navClock||0)-dt);
 const target=storyNavTarget();
 if(!target) {story.nav=null;return;}
 let nav=story.nav;
 let stale=!nav||nav.failed||Math.abs((nav.tx??0)-target.x)>.001||Math.abs((nav.ty??0)-target.y)>.001;
 if(!stale&&story.navClock<=0&&nav.path.length) {
  const cursor=nav.path[Math.min(nav.cursor||0,nav.path.length-1)];
  if(!cursor||Math.hypot(player.x-cursor.x,player.y-cursor.y)>3.6) stale=true;
 }
 if(stale&&story.navClock<=0) {
  const built=navBuildPath(player.x,player.y,target.x,target.y);
  if(built) {
   built.tx=target.x;built.ty=target.y;built.cursor=0;
   story.nav=built;
   story.navDistance=built.length;
   const shifted=Math.hypot(built.goal.x-target.x,built.goal.y-target.y)>.6;
   if(shifted||built.recovered) {
    if(!story.navRecovered) setNotice('路线受阻 · 已改标最近可到达位置',2.6);
    story.navRecovered=true;
    if(shifted) story.navGoal={x:built.goal.x,y:built.goal.y};
   }
  } else {
   story.nav={failed:true,path:[],cursor:0,tx:target.x,ty:target.y};
   story.navDistance=Math.hypot(player.x-target.x,player.y-target.y);
   if(!story.navRecovered) setNotice('路线受阻 · 按屏幕边缘方向继续前进',2.6);
   story.navRecovered=true;
  }
  story.navClock=1.0;
  nav=story.nav;
 }
 nav=story.nav;
 if(!nav||nav.failed||!nav.path||!nav.path.length) {
  story.navDistance=Math.hypot(player.x-target.x,player.y-target.y);
  return;
 }
 while(nav.cursor<nav.path.length-1&&Math.hypot(player.x-nav.path[nav.cursor].x,player.y-nav.path[nav.cursor].y)<.95&&walkableLine(player.x,player.y,nav.path[nav.cursor+1].x,nav.path[nav.cursor+1].y,.23)) nav.cursor++;
 let distance=Math.hypot(player.x-nav.path[nav.cursor].x,player.y-nav.path[nav.cursor].y);
 for(let i=nav.cursor;i<nav.path.length-1;i++)
  distance+=Math.hypot(nav.path[i+1].x-nav.path[i].x,nav.path[i+1].y-nav.path[i].y);
 story.navDistance=distance;
}
function startStory(index,options) {
 const opts=options||{};
 storyChapter=clamp(index,0,STORY_CHAPTERS.length-1);
 const chapter=STORY_CHAPTERS[storyChapter];
 applyMap(chapter.map,true);
 reset();
 const checkpoint=opts.fromStart||storyChapter!==storyProgress?null:storyCheckpointForChapter(storyChapter);
 const resume=checkpoint?storyResumePoint(chapter,checkpoint.act):null;
 const startAct=resume?checkpoint.act:0;
 if(resume) {player.x=resume.x;player.y=resume.y;resetPlayerVertical();}
 story={chapter:storyChapter,act:startAct,objective:null,spawned:0,pending:0,spawnTimer:1,aliveCap:6,
  bossSpawned:false,hold:0,holdNeed:0,nav:null,navClock:0,navDistance:null,navGoal:null,navRecovered:false,
  barkClock:0,ended:false};
 wave=storyChapter*2+1;
 spawnSquad();
 setMode('play');activateAudio();startAmbience();lockAim();
 save('blackout-story-chapter',storyChapter);
 if(resume) setNotice('检查点恢复 · 阶段 '+(startAct+1)+' / '+chapter.acts.length,2.8);
 else if(checkpoint) setNotice('安全检查点不可用 · 从本章开头开始',3);
 if(!resume&&chapter.intro) for(const [who,line] of chapter.intro) say(who,line,4.2);
 setupStoryAct(startAct,true);
}
function spawnStoryBoss(point) {
 let x=point?point[0]:player.x,y=point?point[1]:player.y;
 if(!fits(x,y,.3)||Math.hypot(x-player.x,y-player.y)<2.4) {
  const base=Math.atan2(y-player.y,x-player.x),height=floorAt(x,y);
  let placed=false;
  for(let attempt=1;attempt<=16&&!placed;attempt++) {
   const angle=base+(attempt%2?1:-1)*Math.PI*2*Math.ceil(attempt/2)/16,radius=2.6+attempt*.16;
   const nx=x+Math.cos(angle)*radius,ny=y+Math.sin(angle)*radius;
   if(fits(nx,ny,.3)&&Math.abs(floorAt(nx,ny)-height)<.7) {x=nx;y=ny;placed=true;}
  }
 }
 spawnAt('boss',x,y,false);
 story.bossSpawned=true;
 alarm=2.2;blast=.35;
}
function setupStoryAct(index,first) {
 const chapter=STORY_CHAPTERS[story.chapter],act=chapter.acts[index];
 if(!act) return;
 story.act=index;
 story.hold=0;story.holding=false;story.holdNeed=act.hold??1.2;
 story.pending=Math.max(0,act.encounter?.count||0);
 story.spawned=0;story.spawnTimer=first?4.5:1.4;story.phaseTime=0;
 story.aliveCap=act.encounter?.cap??4;
 story.navGoal=act.point?{x:act.point[0],y:act.point[1]}:null;
 story.nav=null;story.navClock=0;story.navDistance=null;story.navRecovered=false;
 story.objective=act.point?{x:act.point[0],y:act.point[1],label:act.label,
  area:act.area||zone(act.point[0],act.point[1]),kind:act.kind||'checkpoint'}:null;
 story.bossSpawned=false;
 wave=story.chapter*2+Math.min(index,2)+1;
 if(act.kind==='boss') {
  spawnStoryBoss(act.point);
  story.spawnTimer=2.2;
 } else if(!first) tone(240,.12,'triangle',.05,210);
 if(act.dialogue) for(const [who,line] of act.dialogue) say(who,line,4);
}
function advanceStoryAct() {
 if(!story||story.ended) return;
 const chapter=STORY_CHAPTERS[story.chapter],completed=chapter.acts[story.act];
 story.act++;
 tone(520,.2,'triangle',.1,780);
 if(story.act>=chapter.acts.length) {chapterComplete();return;}
 saveStoryCheckpoint(story.chapter,story.act);
 setNotice((completed&&completed.kind==='boss'?'首领击倒 · ':'检查点确认 · ')+chapter.acts[story.act].label,2.4);
 setupStoryAct(story.act,false);
}
function chapterComplete() {
 const chapter=STORY_CHAPTERS[story.chapter];
 const finishedChapter=story.chapter,bonus=140+finishedChapter*90;
 story.ended=true;story=null;
 clearStoryCheckpoint(finishedChapter);
 earn(bonus);
 storyProgress=Math.max(storyProgress,finishedChapter+1);
 save('blackout-story-progress',storyProgress);
 save('blackout-story-chapter',Math.min(finishedChapter+1,STORY_CHAPTERS.length-1));
 storyChapter=Math.min(finishedChapter+1,STORY_CHAPTERS.length-1);
 tone(523,.22,'triangle',.1,700);tone(659,.26,'triangle',.08,880);
 if(finishedChapter>=STORY_CHAPTERS.length-1) {
  modal('over','战役完成 / DAWN','破晓 · 05:40',
   chapter.outro+' 感染源已经确认，样本送到车队手里。接下来的事，交给天亮以后。本章军费 +₡'+bonus+'。',
   '返回主菜单',true,()=>{save('blackout-style','survival');playStyle='survival';applyMap(survivalMap,false);setMode('menu');});
 } else {
  modal('over','章节完成 / CHAPTER CLEAR','第'+['一','二','三','四','五'][finishedChapter]+'章完成 · '+chapter.title,
   chapter.outro+' 本章军费 +₡'+bonus+'。','前往下一章',true,()=>startStory(finishedChapter+1));
 }
}
function updateStory(dt) {
 if(!story||story.ended) return;
 const chapter=STORY_CHAPTERS[story.chapter],act=chapter.acts[story.act];
 if(!act) return;
 story.phaseTime+=dt;
 // 有限遭遇：每段只补充固定数量，用尽后不再刷新。
 if(story.pending>0) {
  story.spawnTimer-=dt;
  if(story.spawnTimer<=0&&enemies.length<story.aliveCap) {
   spawn(storyEnemyType(story.chapter));
   story.pending--;story.spawned++;
   story.spawnTimer=1.1+Math.random()*1.1;
  }
 }
 if(act.kind==='boss') {
  if(!story.bossSpawned) spawnStoryBoss(act.point);
  const boss=enemies.find(z=>z.boss);
  if(story.bossSpawned&&!boss) {advanceStoryAct();return;}
 } else {
  // 到达检查点后短时确认即可推进；不等清场，也不限制剩余敌人。
  const radius=act.radius??1.9;
  const atPoint=point=>{
   const heightOk=Math.abs(floorAt(player.x,player.y)-floorAt(point.x,point.y))<=.85;
   return heightOk&&Math.hypot(player.x-point.x,player.y-point.y)<=radius&&walkableLine(player.x,player.y,point.x,point.y,.20);
  };
  let reached=atPoint({x:act.point[0],y:act.point[1]});
  if(!reached&&story.navGoal) reached=atPoint(story.navGoal);
  story.holding=reached;
  if(reached) {
   story.hold=(story.hold||0)+dt;
   if(story.hold>=(act.hold??1.2)) {advanceStoryAct();return;}
  } else story.hold=Math.max(0,(story.hold||0)-dt*2.4);
 }
 updateStoryNav(dt);
 story.barkClock=(story.barkClock??0)+dt;
 if(story.barkClock>32&&!dialogueCurrent&&!dialogueQueue.length) {
  story.barkClock=0;
  const lines={
   qin:['这鬼地方，永远走不完。','别停，停下来就完了。','子弹省着点用。','我闻到海风了，快到了。'],
   lin:['我还剩两卷绷带。','注意脚下，别踩进积水。','样本还在，别担心。','谁受伤了就说一声。'],
   qi:['前面好像有动静。','这条路比送外卖近多了。','我数着呢，还有三个路口。','别回头，跟着我。']
  };
  const who=['qin','lin','qi'][Math.floor(Math.random()*3)],pool=lines[who];
  say(who,pool[Math.floor(Math.random()*pool.length)],3.6);
 }
}
function downNpc(n) {
 n.downed=true;n.downT=0;n.downDir=n.yaw+Math.PI;n.revive=0;n.hp=0;
 n.yieldPoint=null;npcSuspendDaily(n);
 say(n.squad.id,'我……撑不住了……',3.6);
 setNotice(n.squad.name+' 倒地 · 靠近即可救援',2.4);
 tone(96,.32,'sawtooth',.1,40);
}
function reviveNpc(n) {
 n.downed=false;n.downT=0;n.hp=Math.round(n.maxHp*.55);n.revive=0;n.fireCd=.9;
 say(n.squad.id,'我没事，继续走。',3.2);
 tone(430,.2,'triangle',.09,650);
}
function nextStepToward(sx,sy,tx,ty) {
 const cols=columns,totalRows=rows;
 let gx=clamp(Math.floor(tx),1,cols-2),gy=clamp(Math.floor(ty),1,totalRows-2);
 if(solid(gx,gy)) {
  let found=false;
  for(const [ox,oy] of [[0,1],[1,0],[0,-1],[-1,0],[1,1],[-1,1],[1,-1],[-1,-1]]) {
   if(!solid(gx+ox,gy+oy)) {gx+=ox;gy+=oy;found=true;break;}
  }
  if(!found) return null;
 }
 const start=Math.floor(sy)*cols+Math.floor(sx),goal=gy*cols+gx;
 if(start===goal||start<0||start>=cols*totalRows) return {x:tx,y:ty};
 const prev=new Int32Array(cols*totalRows).fill(-1);
 const queue=[start];prev[start]=start;
 let found=-1;
 for(let head=0;head<queue.length;head++) {
  const at=queue[head],x=at%cols,y=Math.floor(at/cols),h0=floorAt(x+.5,y+.5);
  for(const [nx,ny] of [[x+1,y],[x-1,y],[x,y+1],[x,y-1]]) {
   if(nx<1||ny<1||nx>=cols-1||ny>=totalRows-1||solid(nx,ny)) continue;
   const ni=ny*cols+nx;
   if(prev[ni]!==-1||Math.abs(floorAt(nx+.5,ny+.5)-h0)>.62) continue;
   prev[ni]=at;queue.push(ni);
   if(ni===goal) {found=ni;break;}
  }
  if(found>=0) break;
 }
 if(found<0) return null;
 let at=found;
 while(prev[at]!==start&&at!==start) at=prev[at];
 return at===start?{x:tx,y:ty}:{x:(at%cols)+.5,y:Math.floor(at/cols)+.5};
}
// Companion navigation uses stable world-space slots; camera movement is not player movement.
function squadTrail() {
 const t=story.squadTrail||(story.squadTrail={x:player.x,y:player.y,angle:player.angle,revision:0});
 const dx=player.x-t.x,dy=player.y-t.y;
 if(Math.hypot(dx,dy)>=.85) {
  t.angle=Math.atan2(dy,dx);t.x=player.x;t.y=player.y;t.revision++;
 }
 return t;
}
function npcFreePoint(x,y,r=.24) {
 return fits(x,y,r)&&Math.abs(floorAt(x,y)-floorAt(player.x,player.y))<=.62;
}
function npcAnchor(n,t,spawning=false) {
 const slots={qin:[-2.5,1.6],lin:[-3.3,-1.5],qi:[-4.5,1.0]};
 const [back,side]=slots[n.squad.id]||[-3,1];
 const c=Math.cos(t.angle),s=Math.sin(t.angle),base={x:t.x,y:t.y};
 const options=[[back,side],[back,0],[back,side*1.5],[back-1,side],[back-1,0],
  [back+.7,side],[back-.7,-side],[back-1.8,0],[-1.7,side*1.5],[-1.5,-side*1.4],
  [-3.2,-side],[-5.2,0],[-6,side],[-.5,side*2],[0,-side*2]];
 // Try nearby cell centers too; this covers dead ends and narrow stair/corridor starts.
 for(let r=2;r<=6;r++) for(let i=0;i<16;i++) {
  const a=Math.PI+(i-7.5)*Math.PI/8;options.push([Math.cos(a)*r,Math.sin(a)*r]);
 }
 let best=null,bestScore=Infinity;
 for(let i=0;i<options.length;i++) {
  const [f,l]=options[i],x=base.x+c*f-s*l,y=base.y+s*f+c*l;
  if(!npcFreePoint(x,y)||Math.hypot(x-player.x,y-player.y)<1.65) continue;
  if(npcs.some(other=>other!==n&&!other.downed&&
    (Math.hypot(x-(other.anchor||other).x,y-(other.anchor||other).y)<.95||
     Math.hypot(x-other.x,y-other.y)<.95))) continue;
  if(npcs.some(other=>other!==n&&other.intent&&other.intent.goal&&
    (other.intent.phase==='travel'||other.intent.phase==='dwell')&&
    Math.hypot(x-other.intent.goal.x,y-other.intent.goal.y)<.85)) continue;
  if(spawning&&npcs.some(other=>Math.hypot(x-other.x,y-other.y)<1.0)) continue;
  const direct=walkableLine(spawning?player.x:n.x,spawning?player.y:n.y,x,y,.21);
  // Initial positions should be actually reachable from spawn, not through walls.
  if(spawning&&!direct) continue;
  const score=i+(direct?0:8)+(f>0?10:0);
  if(score<bestScore) {best={x,y};bestScore=score;}
 }
 if(!best&&spawning) {
  // If the start is tight, select a distinct reachable open cell rather than cloning at the player.
  for(let r=1;r<=8&&!best;r++) for(let oy=-r;oy<=r&&!best;oy++) for(let ox=-r;ox<=r;ox++) {
   const x=Math.floor(player.x)+ox+.5,y=Math.floor(player.y)+oy+.5;
   if(!npcFreePoint(x,y)||Math.hypot(x-player.x,y-player.y)<1.05||
      npcs.some(o=>Math.hypot(x-o.x,y-o.y)<.85)||!nextStepToward(player.x,player.y,x,y)) continue;
   best={x,y};break;
  }
 }
 return best;
}
function npcMove(n,dx,dy) {
 const x=n.x,y=n.y,oldDist=Math.hypot(x-player.x,y-player.y);
 const safe=()=>{
  const newDist=Math.hypot(n.x-player.x,n.y-player.y);
  if(newDist<.92&&newDist<oldDist-.0001) return false;
  for(const o of npcs) {
   if(o===n||o.downed) continue;
   const before=Math.hypot(x-o.x,y-o.y),after=Math.hypot(n.x-o.x,n.y-o.y);
   if(after<.66&&after<before-.0001) return false;
  }
  return true;
 };
 move(n,dx,dy,.21);
 if(!safe()) {
  n.x=x;n.y=y;
  // Try one free sliding axis, never push another actor or the player.
  if(Math.abs(dx)>.0001&&Math.abs(dy)>.0001) {
   const axes=Math.abs(dx)>=Math.abs(dy)?[[dx,0],[0,dy]]:[[0,dy],[dx,0]];
   for(const [ax,ay] of axes){move(n,ax,ay,.21);if(safe()&&Math.hypot(n.x-x,n.y-y)>.0001)break;n.x=x;n.y=y;}
  }
 }
 return Math.hypot(n.x-x,n.y-y);
}
function npcStep(n,tx,ty,speed,dt,stop=.45) {
 const dx=tx-n.x,dy=ty-n.y,distance=Math.hypot(dx,dy);
 if(distance<=stop) return 0;
 let vx=dx,vy=dy,pd=distance,remaining=distance-stop;
 if(walkableLine(n.x,n.y,tx,ty,.21,stop)) {
  n.pathPoint=null;n.pathGoal=null;
 } else {
  n.pathTimer=(n.pathTimer??0)-dt;
  if(n.pathTimer<=0||!n.pathPoint||!n.pathGoal||Math.hypot(n.pathGoal.x-tx,n.pathGoal.y-ty)>.7||
     Math.hypot(n.pathPoint.x-n.x,n.pathPoint.y-n.y)<.14) {
   let p=nextStepToward(n.x,n.y,tx,ty);
   if(p&&!walkableLine(n.x,n.y,p.x,p.y,.21)) p={x:Math.floor(n.x)+.5,y:Math.floor(n.y)+.5};
   n.pathPoint=p;n.pathGoal={x:tx,y:ty};n.pathTimer=.48;
  }
  if(!n.pathPoint) return 0;
  vx=n.pathPoint.x-n.x;vy=n.pathPoint.y-n.y;pd=Math.hypot(vx,vy);remaining=pd;
 }
 if(pd<.015) return 0;
 const stride=Math.min(remaining,speed*dt);
 const moved=npcMove(n,vx/pd*stride,vy/pd*stride);
 n.anim+=moved*3.2;
 return moved;
}
function npcYieldPoint(n) {
 const p=player,c=Math.cos(p.angle),s=Math.sin(p.angle);
 const dx=n.x-p.x,dy=n.y-p.y,d=Math.hypot(dx,dy);
 // Right/left signed coordinate must use the same lateral axis as the destination.
 const side=Math.abs(-s*dx+c*dy)>.12?Math.sign(-s*dx+c*dy):(n.sideBias||1);
 const points=[[-.5,side*2.3],[.15,side*2.35],[-1.7,side*1.7],[-2.35,0],
  [.8,side*2.35],[-1.6,-side*1.6],[.15,-side*2.35]];
 if(d>.01) points.push([(dx*c+dy*s)/d*3.05,(-dx*s+dy*c)/d*3.05]);
 for(const [f,l] of points) {
  const x=p.x+c*f-s*l,y=p.y+s*f+c*l;
  if(!npcFreePoint(x,y)||!walkableLine(n.x,n.y,x,y,.21)) continue;
  // Avoid taking the short route straight through the player's body.
  const vx=x-n.x,vy=y-n.y,len2=vx*vx+vy*vy;
  const k=len2?clamp(((p.x-n.x)*vx+(p.y-n.y)*vy)/len2,0,1):0;
  const near=Math.hypot(n.x+vx*k-p.x,n.y+vy*k-p.y);
  if(near<Math.min(.94,d)-.025) continue;
  if(npcs.some(o=>o!==n&&!o.downed&&Math.hypot(o.x-x,o.y-y)<.82)) continue;
  // Do not park a yielding companion on another companion's reserved daily goal.
  if(npcs.some(o=>o!==n&&o.intent&&o.intent.goal&&
    (o.intent.phase==='travel'||o.intent.phase==='dwell')&&
    Math.hypot(o.intent.goal.x-x,o.intent.goal.y-y)<.88)) continue;
  return {x,y,fromX:p.x,fromY:p.y,side,parkAhead:f>1.1&&Math.abs(l)<1.3};
 }
 return null;
}
function npcFace(n,angle,dt,rate=5.8) {
 const before=n.yaw??angle;
 const delta=Math.atan2(Math.sin(angle-before),Math.cos(angle-before));
 n.yaw=before+clamp(delta,-rate*dt,rate*dt);
}
// Everyday companion autonomy. This only decides non-combat activities: where to
// stand, what to look at and when to rest/talk. Combat, rescue and healing priorities
// below remain untouched and always pre-empt these tasks.
const NPC_DAILY_MAX_MOVERS=2;
const NPC_DAILY_KINDS={inspect:'查看',observe:'观察',rest:'休息',care:'照看',chat:'交谈',
 follow:'跟随',regroup:'集合',rescue:'救援',combat:'警戒'};
const NPC_DAILY_PROP_LABELS={vent:'通风口',workbench:'工作台',locker:'储物柜',vending:'自动售货机',
 valve:'阀门',pipe:'管线',cable:'线缆',door:'门禁',mast:'灯杆',monitor:'监视器',tank:'储罐',
 bench:'长椅',gurney:'担架',iv:'输液架',curtain:'隔帘',bin:'垃圾桶',hoop:'篮筐',barrier:'路障',
 pallet:'货盘',cone:'路锥',rails:'铁轨',crate:'货箱',barrel:'油桶',court:'场地标线',washing:'洗衣台'};
const NPC_DAILY_PROFILES={
 qin:{radius:7.4,speed:1.65,dwell:[6,10],wait:[3.5,6.5],fixedKind:'observe',prefer:2.6,
  types:{vent:3.2,workbench:3.1,locker:2.7,vending:2.9,valve:2.5,pipe:2.2,cable:1.9,
   door:2.1,mast:2.1,monitor:2.6,tank:2.0,bin:1.4,rails:1.7,sign:3.0,
   pallet:1.6,crate:1.4,barrel:1.3,cone:1.1}},
 lin:{radius:6.6,speed:1.45,dwell:[8,12],wait:[4,7],fixedKind:'rest',prefer:3.0,
  types:{bench:3.4,gurney:2.9,iv:2.7,curtain:2.1,tank:1.9,locker:1.8,
   workbench:1.7,vending:1.9,bin:1.2,sign:1.3,pallet:1.4,barrier:1.2}},
 qi:{radius:8.6,speed:1.95,dwell:[4.5,7.5],wait:[3,5.5],fixedKind:'observe',prefer:4.6,
  types:{door:2.1,vent:2.4,pipe:1.9,cable:1.8,mast:2.1,hoop:2.0,barrier:1.8,
   pallet:1.6,cone:1.8,rails:2.0,workbench:1.8,sign:2.3,valve:2.0,monitor:2.2,tank:1.8}}
};
const NPC_DAILY_LINES={
 qin:{inspect:['这处接口还没锈死。','标牌上的编号对得上。','以前这里应该有人值守。'],
  observe:['风向变了，雨小了一点。','这边比刚才安静。']},
 lin:{rest:['我在这儿缓一下。','还有半卷绷带，够用。','你们先别走太远。'],
  care:['你那边还撑得住吗？','别硬扛，累了就说。','我在这儿看着，你歇口气。'],
  chat:['刚才那阵跑得有点急。','水壶还在，谁要喝？']},
 qi:{observe:['那边好像有条岔路。','我去前面看一眼就回来。','这地方以前是做什么的？'],
  inspect:['这扇门后面是通的。','这根线还带电。']}
};
function npcProfile(n) {
 return NPC_DAILY_PROFILES[n.squad.id]||NPC_DAILY_PROFILES.qin;
}
// n.intent is a plain public object (kind/phase/goal/time/label) for inspection;
// the state machine only mutates it, it never replaces the object reference.
function npcNewIntent(index,id) {
 const profile=NPC_DAILY_PROFILES[id]||NPC_DAILY_PROFILES.qin;
 return {kind:'follow',phase:'follow',goal:null,look:null,
  time:2.2+index*2.7+Math.random()*1.2,duration:0,dwell:profile.dwell[0],
  stuck:0,playerX:player.x,playerY:player.y,speed:profile.speed,label:'跟随',yielding:false,index};
}
function npcIntentLabel(n) {
 if(!n) return '在队';
 if(n.yieldPoint) return '让路';
 const i=n.intent;
 if(!i) return '在队';
 if(i.phase==='wait'||i.phase==='settled') return '停留';
 return NPC_DAILY_KINDS[i.kind]||'在队';
}
function npcPriorityIntent(n,kind,goal=null) {
 const i=n.intent;
 if(!i) return;
 i.kind=kind;i.phase='priority';i.time=0;i.stuck=0;i.look=null;
 i.goal=goal?{x:goal.x,y:goal.y,look:null,label:goal.label||''}:null;
 i.label=npcIntentLabel(n);
}
function npcSuspendDaily(n) {
 const i=n.intent;
 if(!i) return;
 if(i.phase==='follow'&&i.kind==='follow') return;
 i.kind='follow';i.phase='follow';i.goal=null;i.look=null;i.stuck=0;
 i.time=2.0+(n.squadIndex||0)*.6+Math.random()*1.2;
 i.label='跟随';
}
function npcAbortDaily(n) {
 const i=n.intent,profile=npcProfile(n);
 if(!i) return;
 i.phase='wait';i.kind=profile.fixedKind;i.goal=null;i.look=null;i.stuck=0;
 i.time=profile.wait[0]+Math.random()*(profile.wait[1]-profile.wait[0]);
 i.label='停留';
}
function npcTrackPlayer(dt) {
 const m=story.playerMotion||(story.playerMotion={x:player.x,y:player.y,speed:0,still:0});
 const d=Math.hypot(player.x-m.x,player.y-m.y);
 const speed=Math.min(12,d/Math.max(dt,.0001));
 m.speed+=(speed-m.speed)*(1-Math.exp(-dt*8));
 if(d<.006) m.still+=dt; else m.still=0;
 if(d>.0005) {m.x=player.x;m.y=player.y;}
 return m;
}
function npcInPlayerFront(x,y,near=3.0,lateralLimit=1.05) {
 const dx=x-player.x,dy=y-player.y;
 const forward=dx*Math.cos(player.angle)+dy*Math.sin(player.angle);
 const lateral=Math.abs(-dx*Math.sin(player.angle)+dy*Math.cos(player.angle));
 return forward>.22&&forward<near+.35&&lateral<lateralLimit;
}
function npcPathAvoidsPlayer(n,tx,ty) {
 const dx=tx-n.x,dy=ty-n.y,length=Math.hypot(dx,dy);
 if(length<.001) return true;
 const startDistance=Math.hypot(n.x-player.x,n.y-player.y);
 const minAllowed=Math.min(2.4,Math.max(.95,startDistance-.03));
 const steps=Math.max(2,Math.ceil(length/.22));
 for(let i=1;i<=steps;i++) {
  const t=i/steps,x=n.x+dx*t,y=n.y+dy*t;
  if(Math.hypot(x-player.x,y-player.y)<minAllowed) return false;
  const relX=x-player.x,relY=y-player.y;
  const forward=relX*Math.cos(player.angle)+relY*Math.sin(player.angle);
  const lateral=Math.abs(-relX*Math.sin(player.angle)+relY*Math.cos(player.angle));
  if(forward>.2&&forward<3.25&&lateral<.82) return false;
 }
 return true;
}
function npcPathAvoidsSquad(n,tx,ty) {
 const dx=tx-n.x,dy=ty-n.y,l2=dx*dx+dy*dy;
 if(l2<.0001) return true;
 const intersects=(x,y,space)=>{
  const start=Math.hypot(n.x-x,n.y-y);
  const t=clamp(((x-n.x)*dx+(y-n.y)*dy)/l2,0,1);
  return Math.hypot(n.x+dx*t-x,n.y+dy*t-y)<Math.min(space,start)-.018;
 };
 for(const o of npcs){
  if(o===n||o.downed) continue;
  if(intersects(o.x,o.y,.84)) return false;
  const i=o.intent;
  if(i&&i.goal&&(i.phase==='travel'||i.phase==='dwell')&&intersects(i.goal.x,i.goal.y,.93))return false;
  if(o.yieldPoint&&intersects(o.yieldPoint.x,o.yieldPoint.y,.84)) return false;
 }
 return true;
}
function npcStaticSpotValid(n,x,y) {
 if(!npcFreePoint(x,y,.23)) return false;
 if(Math.abs(floorAt(x,y)-floorAt(n.x,n.y))>.55) return false;
 const dp=Math.hypot(x-player.x,y-player.y);
 if(dp<2.65||dp>7.5) return false;
 const dn=Math.hypot(x-n.x,y-n.y);
 if(dn<1.12||dn>4.15) return false;
 if(npcInPlayerFront(x,y,3.0,1.02)) return false;
 for(const other of npcs) {
  if(other===n||other.downed) continue;
  if(Math.hypot(x-other.x,y-other.y)<1.0) return false;
  const oi=other.intent;
  if(oi&&oi.goal&&(oi.phase==='travel'||oi.phase==='dwell')&&
    Math.hypot(x-oi.goal.x,y-oi.goal.y)<1.2) return false;
 }
 return true;
}
function npcThreatNear(n) {
 for(const z of enemies) {
  if(Math.hypot(z.x-n.x,z.y-n.y)<5.0) return true;
  if(Math.hypot(z.x-player.x,z.y-player.y)<7.5&&visible(player.x,player.y,z.x,z.y)) return true;
 }
 return false;
}
function npcDailyTaskAllowed(n,distToPlayer,motion) {
 const i=n.intent;
 if(!story||!i||n.downed||n.yieldPoint) return false;
 if(i.phase!=='follow'&&i.phase!=='travel'&&i.phase!=='dwell'&&i.phase!=='wait') return false;
 if(distToPlayer>9.5) return false;
 if(npcs.some(o=>o.downed)) return false;
 // A real walk-away cancels the local task; camera rotation never changes playerX/Y.
 if(i.phase!=='follow'&&Math.hypot(player.x-i.playerX,player.y-i.playerY)>6.5) return false;
 if(motion&&motion.speed>4.6) return false;
 if(npcThreatNear(n)) return false;
 return true;
}
function npcAutoMoverCount() {
 let count=0;
 for(const n of npcs) if(!n.downed&&n.intent&&n.intent.phase==='travel') count++;
 return count;
}
function npcDailyPropLabel(type) {
 return NPC_DAILY_PROP_LABELS[type]||'设施';
}
function npcDailyLandmarks(n,profile) {
 const out=[];
 const add=(x,y,label,type,weight,source)=>{
  if(!Number.isFinite(x)||!Number.isFinite(y)) return;
  const dn=Math.hypot(x-n.x,y-n.y),dp=Math.hypot(x-player.x,y-player.y);
  if(dn<1.0||dn>profile.radius||dp>8.2||dp<1.2) return;
  out.push({x,y,label:label||'地标',type:type||'landmark',weight:weight||1,source});
 };
 for(const p of (MAP.props||[])) {
  const weight=profile.types[p.t];
  if(!weight) continue;
  add(p.x,p.z,npcDailyPropLabel(p.t),p.t,weight,'prop');
 }
 for(const s of (MAP.wallSigns||[])) {
  const weight=profile.types.sign;
  if(!weight) continue;
  add(s.x,s.z,s.text||'标牌','sign',weight*.85,'sign');
 }
 for(const s of (MAP.signs||[])) {
  const weight=profile.types.sign;
  if(!weight) continue;
  add((s[0]+s[1])/2,s[2],s[3]||'标牌','sign',weight*.9,'sign');
 }
 return out;
}
function npcStandCandidatesFor(n,landmark,profile,kind) {
 const base=Math.atan2(n.y-landmark.y,n.x-landmark.x);
 const result=[];
 const radii=[1.25,1.5,1.72,2.0];
 const offsets=[0,.5,-.5,1.0,-1.0,1.6,-1.6,Math.PI];
 for(const radius of radii) {
  let accepted=0;
  for(const off of offsets) {
   const angle=base+off;
   const x=landmark.x+Math.cos(angle)*radius,y=landmark.y+Math.sin(angle)*radius;
   if(!npcStaticSpotValid(n,x,y)) continue;
   if(!npcPathAvoidsPlayer(n,x,y)||!npcPathAvoidsSquad(n,x,y)) continue;
   if(!walkableLine(n.x,n.y,x,y,.21)) continue;
   const dn=Math.hypot(x-n.x,y-n.y),dp=Math.hypot(x-player.x,y-player.y);
   let score=Math.abs(dn-(profile.prefer||3))*.34+Math.abs(radius-1.4)*.5+Math.abs(off)*.12;
   score-=Math.min(3.2,landmark.weight||1)*.24;
   score+=Math.abs(dp-3.4)*.16+Math.random()*.16;
   result.push({x,y,look:{x:landmark.x,y:landmark.y},label:landmark.label,
    kind,source:landmark.source,score});
   if(++accepted>=3) break;
  }
 }
 return result;
}
function npcCompanionCandidates(n,profile) {
 if(n.squad.id!=='lin') return [];
 const result=[];
 for(const other of npcs) {
  if(other===n||other.downed) continue;
  const dn=Math.hypot(other.x-n.x,other.y-n.y),dp=Math.hypot(other.x-player.x,other.y-player.y);
  if(dn<1.4||dn>profile.radius||dp>7.4) continue;
  const base=Math.atan2(n.y-other.y,n.x-other.x);
  for(const radius of [1.35,1.58]) for(const off of [0,.7,-.7,1.4,-1.4,Math.PI]) {
   const angle=base+off;
   const x=other.x+Math.cos(angle)*radius,y=other.y+Math.sin(angle)*radius;
   if(!npcStaticSpotValid(n,x,y)) continue;
   if(!npcPathAvoidsPlayer(n,x,y)||!npcPathAvoidsSquad(n,x,y)) continue;
   if(!walkableLine(n.x,n.y,x,y,.21)) continue;
   if(!visible(x,y,other.x,other.y)) continue;
   const talk=other.intent&&(other.intent.phase==='dwell'||other.intent.phase==='wait')&&
    Math.random()<.55;
   const kind=talk?'chat':'care';
   const score=Math.hypot(x-n.x,y-n.y)*.38+Math.abs(radius-1.45)*.6-
    (talk?.3:0)+Math.random()*.15-.55;
   result.push({x,y,look:{x:other.x,y:other.y},label:other.squad.name,
    kind,source:'companion',score});
   if(result.length>=8) return result;
  }
 }
 return result;
}
function npcNearbyDailyGoals(n) {
 const out=[],role=n.squad.id,want=role==='qi'?2.7:role==='lin'?1.55:2.1;
 const base=(n.yaw||0)+(n.squadIndex||0)*.43,prev=n.intent&&n.intent.previousStart;
 for(const radius of [1.35,1.85,2.45,3.05]) for(let j=0;j<16;j++) {
  const a=base+j*Math.PI/8,c=Math.cos(a),q=Math.sin(a),x=n.x+c*radius,y=n.y+q*radius;
  if(!npcStaticSpotValid(n,x,y)||!npcPathAvoidsPlayer(n,x,y)||!npcPathAvoidsSquad(n,x,y)) continue;
  if(!walkableLine(n.x,n.y,x,y,.21))continue;
  let look={x:x+c*1.7,y:y+q*1.7};
  if(!fits(look.x,look.y,.12)||!visible(x,y,look.x,look.y))look={x:n.x,y:n.y};
  const backtrack=prev&&Math.hypot(x-prev.x,y-prev.y)<1.1?1.7:0;
  out.push({x,y,look,label:zone(x,y),kind:role==='lin'?'rest':'observe',source:'nearby',
   score:Math.abs(radius-want)*.55+Math.abs(Math.hypot(x-player.x,y-player.y)-3.7)*.22+backtrack+Math.random()*.22});
 }
 return out;
}
function npcChooseDailyGoal(n) {
 const profile=npcProfile(n);
 const kind=n.squad.id==='lin'?'rest':(n.squad.id==='qin'?'inspect':'observe');
 const options=[];
 for(const landmark of npcDailyLandmarks(n,profile))
  options.push(...npcStandCandidatesFor(n,landmark,profile,kind));
 if(n.squad.id==='lin') options.push(...npcCompanionCandidates(n,profile));
 if(!options.length) options.push(...npcNearbyDailyGoals(n));
 if(!options.length) return null;
 options.sort((a,b)=>a.score-b.score);
 return options[Math.floor(Math.random()*Math.min(3,options.length))];
}
function npcFixedLook(n) {
 const order=[0,1,2,3,4,5,6,7].map(i=>(i+(n.squadIndex||0)*2)%8);
 for(const step of order) {
  const angle=step*Math.PI/4;
  const x=n.x+Math.cos(angle)*2.4,y=n.y+Math.sin(angle)*2.4;
  if(!fits(x,y,.18)||Math.abs(floorAt(x,y)-floorAt(n.x,n.y))>.55) continue;
  if(!visible(n.x,n.y,x,y)) continue;
  if(Math.hypot(x-player.x,y-player.y)<1.8) continue;
  return {x,y};
 }
 const away=Math.atan2(n.y-player.y,n.x-player.x);
 return {x:n.x+Math.cos(away)*1.9,y:n.y+Math.sin(away)*1.9};
}
function npcMaybeDailyLine(n,kind) {
 if(!n.intent||n.sceneCd>0||dialogueCurrent||dialogueQueue.length||mode!=='play') return;
 if(Math.random()>.5) return;
 const pools=NPC_DAILY_LINES[n.squad.id]||{},lines=pools[kind]||pools.observe||pools.rest;
 if(!lines||!lines.length) return;
 say(n.squad.id,lines[Math.floor(Math.random()*lines.length)],3.6);
 n.sceneCd=32+Math.random()*20;
}
function npcBeginFixed(n) {
 const i=n.intent,profile=npcProfile(n);
 if(!i) return;
 i.kind=profile.fixedKind;i.phase='dwell';
 i.goal={x:n.x,y:n.y,look:npcFixedLook(n),
  label:n.squad.id==='lin'?'原地休息':'原地观察',source:'fixed'};
 i.look=i.goal.look;
 i.time=profile.dwell[0]+Math.random()*(profile.dwell[1]-profile.dwell[0]);
 i.dwell=i.time;i.playerX=player.x;i.playerY=player.y;i.stuck=0;
 i.label=npcIntentLabel(n);
 npcMaybeDailyLine(n,i.kind);
}
function npcTryStartDaily(n,motion) {
 const i=n.intent;
 if(!i) return 'busy';
 if(npcAutoMoverCount()>=NPC_DAILY_MAX_MOVERS) {
  i.time=1.2+Math.random()*1.1;
  return 'busy';
 }
 if(motion.speed>=3.0) {
  i.time=.8+Math.random()*.8;
  return 'wait';
 }
 const goal=npcChooseDailyGoal(n);
 if(!goal) {npcBeginFixed(n);return 'fixed';}
 const profile=npcProfile(n);
 i.previousStart={x:n.x,y:n.y};
 i.kind=goal.kind;i.phase='travel';i.goal=goal;i.look=goal.look;
 i.playerX=player.x;i.playerY=player.y;i.speed=profile.speed;
 i.time=Math.max(5,Math.hypot(goal.x-n.x,goal.y-n.y)/profile.speed+4.5);
 i.dwell=profile.dwell[0]+Math.random()*(profile.dwell[1]-profile.dwell[0]);
 i.stuck=0;i.label=npcIntentLabel(n);
 return 'started';
}
function npcDailyPrepare(n,motion) {
 const i=n.intent,profile=npcProfile(n);
 if(!i) return null;
 if(i.phase==='travel') {
  if(!i.goal||i.time<=0) {npcAbortDaily(n);return null;}
  // If the player walks into the old destination, stop short instead of crowding them.
  if(Math.hypot(i.goal.x-player.x,i.goal.y-player.y)<1.75) {npcAbortDaily(n);return null;}
  return {x:i.goal.x,y:i.goal.y,speed:i.speed||profile.speed,stop:.18};
 }
 if(i.phase==='dwell') {
  if(i.time<=0) {
   i.phase='wait';i.goal=null;i.look=null;
   i.time=profile.wait[0]+Math.random()*(profile.wait[1]-profile.wait[0]);
   i.label='停留';
  }
  return null;
 }
 if(i.phase==='wait') {
  if(i.time>0) return null;
  if(motion.speed>=3.0) {i.time=.8+Math.random()*.8;return null;}
  return npcTryStartDaily(n,motion)==='started'
   ? {x:i.goal.x,y:i.goal.y,speed:i.speed,stop:.18} : null;
 }
 return null;
}
function npcDailyAfterMove(n,dt,moved) {
 const i=n.intent;
 if(!i||i.phase!=='travel') return;
 const goal=i.goal;
 if(goal&&Math.hypot(n.x-goal.x,n.y-goal.y)<=.30) {
  i.phase='dwell';i.time=i.dwell||npcProfile(n).dwell[0];
  i.stuck=0;i.arrived={x:n.x,y:n.y};
  npcMaybeDailyLine(n,i.kind);
  return;
 }
 if(moved<.12*dt) i.stuck=(i.stuck||0)+dt; else i.stuck=0;
 if(i.stuck>1.35||i.time<=0) npcAbortDaily(n);
}
function npcTarget(n) {
 let best=null,bestScore=Infinity;
 for(const z of enemies) {
  const distance=Math.hypot(z.x-n.x,z.y-n.y);
  if(distance>20||!visible(n.x,n.y,z.x,z.y)) continue;
  let score=distance;
  if(z.boss) score-=5;
  else if(z.elite) score-=2.5;
  if(z.type==='bomber'&&distance<7) score-=3;
  if(score<bestScore) {best=z;bestScore=score;}
 }
 return best;
}
function npcFire(n,target) {
 n.fireCd=Math.max(.16,n.squad.rate*(.78+Math.random()*.55));
 n.muzzle=.07;
 const muzzleX=n.x+Math.cos(n.yaw)*.30,muzzleY=n.y+Math.sin(n.yaw)*.30;
 const floor=floorAt(target.x,target.y);
 tracers.push({x1:muzzleX,y1:muzzleY,z1:floorAt(n.x,n.y)+1.30,x2:target.x,y2:target.y,z2:floor+types[target.type].height*.62,life:.085,maxLife:.085});
 if(!muted&&audio&&audio.state==='running') tone(620,.035,'square',.014,430);
 const distance=Math.hypot(target.x-n.x,target.y-n.y);
 if(Math.random()<clamp(.90-distance*.030,.42,.86)) {
  target.hp-=n.squad.damage*(.85+Math.random()*.3);target.flash=.10;
  // bloodBurst takes a height above the local floor; passing floor+1.05 here
  // used to add floorAt() a second time and float the motes one storey up.
  bloodBurst(target.x,target.y,1.05,target.x-n.x,target.y-n.y,5,.9);
  if(target.hp<=0&&enemies.includes(target)) {
   killEnemy(target,Math.atan2(target.y-n.y,target.x-n.x));
   kills++;earn(Math.round(killValue(target.type,false)*.5));
   if(target.type==='bomber') explodeGrenade({x:target.x,y:target.y});
  }
 }
}
function updateNpcs(dt) {
 if(!story) return;
 if(!route.length) updateRoute();
 const trail=squadTrail(),motion=npcTrackPlayer(dt);
 for(const n of npcs) {
  n.flash=Math.max(0,n.flash-dt);n.muzzle=Math.max(0,n.muzzle-dt);n.barkCd=Math.max(0,(n.barkCd??0)-dt);
  n.hurtCd=Math.max(0,(n.hurtCd??0)-dt);n.healCd=Math.max(0,(n.healCd??0)-dt);
  n.sceneCd=Math.max(0,(n.sceneCd??0)-dt);n.yieldCooldown=Math.max(0,(n.yieldCooldown??0)-dt);
  if(n.intent) n.intent.time=Math.max(0,n.intent.time-dt);
  if(n.downed&&n.intent){n.intent.yielding=false;n.intent.label='救援';}
  if(n.downed) {
   n.downT=(n.downT??0)+dt;
   let helpers=0;
   for(const other of npcs) if(other!==n&&!other.downed&&Math.hypot(other.x-n.x,other.y-n.y)<1.75) helpers++;
   if(Math.hypot(player.x-n.x,player.y-n.y)<2.2) helpers++;
   if(helpers) n.revive=(n.revive??0)+dt*(.7+helpers*.45);
   else n.revive=Math.max(0,(n.revive??0)-dt*.35);
   if(n.revive>2.0||n.downT>18) reviveNpc(n);
  } else n.revive=0;
 }
 for(const n of npcs) {
  if(n.downed) continue;
  const role=n.squad.id,target=npcTarget(n);
  const distToPlayer=Math.hypot(player.x-n.x,player.y-n.y);
  let rescue=null,rescueDist=Infinity;
  for(const other of npcs) {
   if(other===n||!other.downed) continue;
   const distance=Math.hypot(other.x-n.x,other.y-n.y);
   if(distance<rescueDist) {rescueDist=distance;rescue=other;}
  }
  const startX=n.x,startY=n.y;
  let desired=null,speed=3.3,stop=.45;
  if(rescue&&rescueDist<13&&(!target||role==='lin'||rescueDist<7)) {
   npcPriorityIntent(n,'rescue',{x:rescue.x,y:rescue.y,label:'救援'});
   desired={x:rescue.x,y:rescue.y};speed=rescueDist>7?4.7:3.6;stop=1.1;n.state='rescue';
  } else if(distToPlayer>19) {
   npcPriorityIntent(n,'regroup');
   desired={x:player.x,y:player.y};speed=4.8;stop=2.8;n.state='regroup';
  } else if(role==='lin'&&player.hp<34&&distToPlayer>4.2) {
   npcPriorityIntent(n,'regroup');
   desired={x:player.x,y:player.y};speed=4.6;stop=3.3;n.state='regroup';
  } else if(target) {
   npcPriorityIntent(n,'combat',{x:target.x,y:target.y,label:'警戒'});
   const distance=Math.hypot(target.x-n.x,target.y-n.y),range=n.squad.range||10;
   if(distance>range+1.5) {desired={x:target.x,y:target.y};speed=role==='qi'?4.2:3.6;n.state='advance';}
   else if(distance<range-4) {
    const angle=Math.atan2(n.y-target.y,n.x-target.x);
    desired={x:target.x+Math.cos(angle)*range,y:target.y+Math.sin(angle)*range};
    speed=3.3;n.state='hold';
   } else {
    // A stationary target no longer generates a constantly rotating destination.
    n.state='fight';
   }
   n.fireCd=Math.max(0,(n.fireCd??0)-dt);
   if(n.fireCd<=0&&distance<=(n.squad.range||10)+4&&visible(n.x,n.y,target.x,target.y)) npcFire(n,target);
  } else {
   const i=n.intent,dailyAllowed=npcDailyTaskAllowed(n,distToPlayer,motion);
   if(i.phase==='priority') npcSuspendDaily(n);
   if(i.phase==='follow') {
    // Fixed follow slots are only used while truly following. Once a daily task
    // starts, the companion keeps that safe spot instead of fighting for a slot.
    if(n.formationRevision!==trail.revision||!n.anchor) {
     const point=npcAnchor(n,trail);
     n.anchor=point||{x:n.x,y:n.y};
     n.formationRevision=trail.revision;
    }
    if(n.anchor) {
     desired=n.anchor;speed=distToPlayer>7?4.7:3.2;n.state='patrol';
     const anchorDist=Math.hypot(n.x-n.anchor.x,n.y-n.anchor.y);
     if(dailyAllowed&&i.time<=0&&anchorDist<1.15&&motion.speed<3.0) {
      const started=npcTryStartDaily(n,motion);
      if(started==='started') {desired={x:i.goal.x,y:i.goal.y};speed=i.speed;stop=.18;n.state='daily';}
      else if(started==='fixed') {desired=null;n.state='daily';}
     }
    }
   } else if(!dailyAllowed) {
    npcSuspendDaily(n);
    if(n.formationRevision!==trail.revision||!n.anchor) {
     const point=npcAnchor(n,trail);
     n.anchor=point||{x:n.x,y:n.y};
     n.formationRevision=trail.revision;
    }
    if(n.anchor) {desired=n.anchor;speed=distToPlayer>7?4.7:3.2;n.state='patrol';}
   } else {
    const daily=npcDailyPrepare(n,motion);
    if(daily) {desired={x:daily.x,y:daily.y};speed=daily.speed;stop=daily.stop;}
    n.state='daily';
   }
  }
  const relX=n.x-player.x,relY=n.y-player.y,relD=Math.hypot(relX,relY);
  const forward=relX*Math.cos(player.angle)+relY*Math.sin(player.angle);
  const lateral=Math.abs(-relX*Math.sin(player.angle)+relY*Math.cos(player.angle));
  // Keep one world-space yielding point until the player has moved away. Merely turning
  // the camera or crossing the centre line cannot reverse the NPC's chosen side.
  if(n.yieldPoint) {
   const y=n.yieldPoint,progress=Math.hypot(player.x-y.fromX,player.y-y.fromY);
   // In a single-file corridor, stop retreating after the first step: the player
   // can walk past the parked companion rather than chasing them down the hall.
   const gx=y.x-y.fromX,gy=y.y-y.fromY,length=Math.hypot(gx,gy)||1;
   const passed=((player.x-y.x)*gx+(player.y-y.y)*gy)/length>.7;
   const parked=Math.hypot(n.x-y.x,n.y-y.y)<.30;
   const safeParked=parked&&relD>1.75&&!npcInPlayerFront(n.x,n.y,3.25,1.15)&&motion.still>1.0;
   if(!y.parkAhead&&safeParked) y.settled=(y.settled||0)+dt; else y.settled=0;
   if(!y.parkAhead&&y.settled>2.4) {
    // The player stayed put and the companion is no longer in the sight line:
    // release the fixed slot, but stay in this safe spot for a short cool-down.
    n.yieldPoint=null;n.yieldCooldown=4.5;n.yieldSafeAt={x:player.x,y:player.y};
    if(!target&&!rescue) {
     const i=n.intent;
     if(i) {i.kind=npcProfile(n).fixedKind;i.phase='wait';i.goal=null;i.look=null;
      i.stuck=0;i.time=3.5+Math.random()*2.5;i.playerX=player.x;i.playerY=player.y;i.label='停留';}
     desired=null;
    }
   } else if(y.parkAhead?(passed||Math.hypot(player.x-y.x,player.y-y.y)>5.5):progress>1.15) {
    n.yieldPoint=null;n.yieldCooldown=1.2;n.yieldSafeAt={x:player.x,y:player.y};
   }
  }
  if(!n.yieldPoint&&n.yieldCooldown<=0&&relD<2.55&&(relD<1.02||(forward>0&&lateral<.68&&forward>relD*.68))) {
   const movedFromSafe=!n.yieldSafeAt||
    Math.hypot(player.x-n.yieldSafeAt.x,player.y-n.yieldSafeAt.y)>.35;
   // Camera-only rotation must not make a parked companion oscillate around the player.
   // Very close personal space still yields immediately even during the cool-down.
   if(relD<1.85||movedFromSafe) {
    n.yieldPoint=npcYieldPoint(n);
    if(n.yieldPoint) {n.yieldPoint.settled=0;npcSuspendDaily(n);}
   }
  }
  if(n.yieldPoint) {
   desired=n.yieldPoint;speed=3.2;stop=.22;n.state='clear';
  } else if(relD<1.02) {
   // No open side: wait without walking into the player; movement will reopen a route.
   npcSuspendDaily(n);desired=null;
  }
  const stepMoved=desired?npcStep(n,desired.x,desired.y,speed,dt,stop):0;
  // A small bounded separation replaces the old per-frame sideways pushes.
  // It cannot cross walls or move toward the player's personal space.
  if(!n.yieldPoint) for(const other of npcs) {
   if(other===n||other.downed) continue;
   const dx=n.x-other.x,dy=n.y-other.y,d=Math.hypot(dx,dy);
   if(d>=.72) continue;
   const angle=d>.005?Math.atan2(dy,dx):(n.squad.id<other.squad.id?0:Math.PI);
   const push=Math.min((.72-d)*2.5,.8)*dt;
   npcMove(n,Math.cos(angle)*push,Math.sin(angle)*push);
  }
  if(n.state==='daily') npcDailyAfterMove(n,dt,stepMoved);
  const movedX=n.x-startX,movedY=n.y-startY;
  if(Math.hypot(movedX,movedY)>dt*.16) npcFace(n,Math.atan2(movedY,movedX),dt);
  else if(n.intent&&n.intent.phase==='dwell') {
   const look=n.intent.look||(n.intent.goal&&n.intent.goal.look);
   if(look) npcFace(n,Math.atan2(look.y-n.y,look.x-n.x),dt,2.2);
  } else if(target&&!n.yieldPoint) npcFace(n,Math.atan2(target.y-n.y,target.x-n.x),dt);
  if(n.intent) {n.intent.label=npcIntentLabel(n);n.intent.yielding=!!n.yieldPoint;}
  // At rest keep the last orientation; no tracking the player's camera.
  for(const z of enemies) {
   if(Math.hypot(z.x-n.x,z.y-n.y)>.95||!visible(z.x,z.y,n.x,n.y)) continue;
   if((n.hurtCd??0)<=0) {
    n.hurtCd=.9+Math.random()*.4;n.hp-=6+storyChapter*2;n.flash=.15;
    if(n.hp<=0) {downNpc(n);break;}
   }
  }
  if(role==='lin'&&n.healCd<=0&&player.hp<78&&distToPlayer<7.5&&!enemies.some(z=>Math.hypot(z.x-n.x,z.y-n.y)<4.5)) {
   player.hp=Math.min(100,player.hp+12);n.healCd=12;
   setNotice('林夏为你处理了伤口',1.6);tone(520,.16,'triangle',.08,760);
  }
  if(n.barkCd<=0&&!dialogueCurrent&&!dialogueQueue.length&&Math.random()<dt*1.2) {
   say(n.squad.id,n.squad.line,3.4);n.barkCd=22+Math.random()*16;
  }
 }
}
function updateStoryHud() {
 const box=$('storyHud');
 if(!story) {box.hidden=true;return;}
 box.hidden=false;
 const chapter=STORY_CHAPTERS[story.chapter],acts=chapter.acts,total=acts.length;
 const act=acts[story.act]||{label:'',point:null,hold:1.2};
 $('storyChapter').textContent=chapter.code+' · '+chapter.title+' · '+chapter.place;
 let extra='';
 if(act.kind==='boss') {
  const bossAlive=enemies.some(z=>z.boss);
  const distance=story.navDistance??(act.point?Math.hypot(player.x-act.point[0],player.y-act.point[1]):0);
  extra=(bossAlive?'首领尚在':'首领已击倒')+' · '+Math.round(distance)+'m';
 }
 else if(story.holding&&story.holdNeed>0) extra='确认 '+Math.min(100,Math.round(story.hold/story.holdNeed*100))+'%';
 else if(act.point) {
  const goal=story.navGoal||{x:act.point[0],y:act.point[1]};
  const distance=story.navDistance??Math.hypot(player.x-goal.x,player.y-goal.y);
  extra=(story.navRecovered?'就近标记 · ':'')+Math.round(distance)+'m';
 }
 const stage='检查点 '+Math.min(story.act+1,total)+' / '+total;
 const area=(act.area||(act.point?zone(act.point[0],act.point[1]):zone(player.x,player.y)));
 $('storyObjective').innerHTML=act.label+'<small>'+stage+' · '+area+(extra?' · '+extra:'')+'</small>';
 $('storySquad').innerHTML=npcs.map(n=>{
  const percent=Math.max(0,Math.round(n.hp/n.maxHp*100));
  const state=n.downed?('救援 '+Math.min(100,Math.round((n.revive||0)/2.2*100))+'%'):('· '+npcIntentLabel(n));
  return '<span class="squadChip'+(n.downed?' down':'')+'"><b>'+n.squad.name+'</b><i><u style="width:'+percent+'%"></u></i>'+state+'</span>';
 }).join('');
}

function showRunSummary() {
 const el=$('runStats'),acc=runShots?Math.round(runHits/runShots*100):0;
 el.hidden=false;
 el.innerHTML=`<div>击杀<b>${kills}</b></div><div>爆头<b>${runHeadshots}</b></div><div>命中率<b>${acc}%</b></div>`
  +`<div>精英击倒<b>${runEliteKills}</b></div><div>暴君击倒<b>${runBossKills}</b></div><div>近战 / 手雷<b>${runMeleeKills} / ${runGrenadeKills}</b></div>`
  +`<div>承受伤害<b>${Math.round(runDamage)}</b></div><div>本次军费<b>₡${runCredits}</b></div><div>总计军费<b>₡${credits}</b></div>`;
}
function modal(next,label,title,body,action,summary=false,onAction=null) {
 $('modalLabel').textContent=label;$('modalTitle').textContent=title;
 $('modalText').textContent=body;$('modalAction').textContent=action;
 modalActionFn=onAction;
 if(summary) showRunSummary(); else $('runStats').hidden=true;
 setMode(next);$('modalAction').focus();
}
function pause() {
 if(mode==='play') modal('pause','行动暂停 / PAUSED','暂停','按 Esc 或点击继续，返回当前波次。','继续战斗');
}
function toggleTactical() {
 if(mode==='map') {setMode('play');lockAim();return;}
 if(mode!=='play') return;
 setMode('map');
 $('tacticalTitle').textContent=MAP.name;
 $('tacticalZone').textContent=zone(player.x,player.y);
 drawMapTerrain(overview,true);
 drawMapMarkers(overview,true);
 $('tacticalClose').focus();
}
function nextWave() {
 wave++;
 const endless=gameMode==='endless';
 const count=endless?Math.min(30,4+wave*2):4+wave*2;
 const specialists=waveSpecials[wave-1]??(endless?['runner','shield','brute','spitter','screamer','shield','runner','brute']:[]);
 spawnQueue=Array(count).fill('walker');
 specialists.forEach((type,index)=>{spawnQueue[Math.floor((index+1)*count/(specialists.length+1))]=type;});
 spawnClock=.8;waveTime=0;
 const bossWave=endless?(wave>=8&&wave%4===0):wave===MAX_WAVE;
 if(bossWave) {spawnQueue.push('boss');setNotice('第 '+wave+' 波 · '+((BOSS_PROFILES[selectedMap]||BOSS_PROFILES.yard).name)+'出现'+(endless?' · 无尽生存':''),3.2);tone(62,.9,'sawtooth',.15,28);}
 else setNotice('第 '+wave+' 波 · '+(firstContact[wave]??'感染者接近')+(wave>=4?' · 精英混入':''),2.4);
 alarm=MAP.theme.alarmWaves?2.4:0;
 tone(190,.22,'triangle',.13,76);
}
function routeLength(x,y) {
 const root=Math.floor(player.y)*columns+Math.floor(player.x);
 if(walkableLine(x,y,player.x,player.y,.2,.65)) return Math.hypot(x-player.x,y-player.y);
 let at=Math.floor(y)*columns+Math.floor(x), steps=0;
 if(!route.length||route[at]===undefined||route[at]<0) return Infinity;
 while(at!==root && steps<columns*rows) {at=route[at];steps++;}
 return at===root?steps+.5:Infinity;
}
function spawn(type) {
 updateRoute();
 const candidates=spawnPoints.map(([x,y],index)=>({
  index,x,y,
  distance:Math.hypot(x-player.x,y-player.y),
  path:routeLength(x,y),
  seen:visible(player.x,player.y,x,y)
 })).filter(p=>Number.isFinite(p.path));
 const safe=candidates.filter(p=>p.distance>=(p.seen?6.5:4.8)&&p.path>=5.2);
 const local=safe.filter(p=>p.path<=18);
 const nearby=local.length?local:safe;
 let pool=nearby.filter(p=>!p.seen&&p.index!==lastSpawn);
 if(!pool.length) pool=nearby.filter(p=>p.index!==lastSpawn);
 if(!pool.length) pool=nearby;
 if(!pool.length) pool=candidates.slice().sort((a,b)=>b.path-a.path).slice(0,4);
 for(const p of pool) {
  p.score=p.path+(p.seen?3.2:0)+(p.index===lastSpawn?4:spawnHistory.includes(p.index)?1.3:0)+Math.random()*.5;
 }
 pool.sort((a,b)=>a.score-b.score);
 let options=pool.slice(0,5);
 if(options.length>1) options=options.filter(p=>p.index!==lastSpawn);
 const weights=options.map((_,i)=>Math.pow(.72,i)), total=weights.reduce((sum,weight)=>sum+weight,0);
 let roll=Math.random()*total, chosen=options[0];
 for(let i=0;i<options.length;i++) {
  roll-=weights[i];
  if(roll<=0) {chosen=options[i];break;}
 }
 if(!chosen) chosen=candidates.sort((a,b)=>b.distance-a.distance)[0] || {index:0,x:spawnPoints[0][0],y:spawnPoints[0][1]};
 lastSpawn=chosen.index;spawnHistory.unshift(chosen.index);spawnHistory.length=Math.min(4,spawnHistory.length);
 const boss=type==='boss',profile=boss?(BOSS_PROFILES[selectedMap]||BOSS_PROFILES.yard):null;
 const elite=boss||(wave>=4&&Math.random()<Math.min(.34,.05+wave*.028));
 const hp=boss?profile.hp:(types[type].hp+Math.max(wave-3,0)*5)*(elite?1.8:1);
 enemies.push({type,x:chosen.x,y:chosen.y,hp,maxHp:hp,attack:.55,anim:Math.random()*6,flash:0,tint:(Math.random()*2-1)*.07,specialCooldown:1.2+Math.random()*.8,specialWindup:0,specialAim:null,rage:0,elite,boss,bossName:boss?profile.name:null,damageScale:boss?profile.damage/34:elite?1.3:1,speedScale:boss?profile.speed/.72:elite?1.1:1});
}
function updateRoute() {
 const root=Math.floor(player.y)*columns+Math.floor(player.x);
 route=Array(columns*rows).fill(-1);
 route[root]=root;
 const queue=[root];
 for(let i=0;i<queue.length;i++) {
  const at=queue[i], x=at%columns,y=Math.floor(at/columns);
  for(const [nx,ny] of [[x+1,y],[x-1,y],[x,y+1],[x,y-1]]) {
   const next=ny*columns+nx;
   if(solid(nx,ny)||route[next]!==-1) continue;
   if(Math.abs(floorAt(nx+.5,ny+.5)-floorAt(x+.5,y+.5))>.62) continue;
   route[next]=at;queue.push(next);
  }
 }
}
function waveCleared() {
 acidShots.length=0;
 if (best<wave) {best=wave;save(bestKey(selectedMap),best);}
 const bonus=80+wave*45;earn(bonus);
 tone(392,.16,'triangle',.07,520);tone(523,.2,'triangle',.06,680);
 if (gameMode!=='endless' && wave===MAX_WAVE) {
  modal('over','行动完成 / SURVIVED','你守住了'+MAP.name,'通过全部 '+MAX_WAVE+' 波 · 击倒 '+kills+' 名感染者。本次军费 ₡'+runCredits+' · 总计 ₡'+credits,'再打一局',true);
  return;
 }
 waveTime=10;used.fill(0);setNotice('波次肃清 · 军费 +₡'+bonus+' · 趁现在补给',2.6);
}
function supplyWave() {return wave+(waveTime>0?1:0);}
function closestSupply() {
 return supplies.findIndex(([x,y])=>Math.hypot(x-player.x,y-player.y)<1.48 && visible(player.x,player.y,x,y));
}
function resupply() {
 if(mode!=='play') return;
 const index=closestSupply();
 if(index<0 || used[index]===supplyWave()) return;
 used[index]=supplyWave();
 for(const def of ownedWeapons()) {
  const stats=gunStats(def),rounds=ammo[def.id];
  if(!rounds) continue;
  rounds.reserve=Math.min(stats.maxReserve,rounds.reserve+Math.max(24,Math.round(stats.startReserve*.4)));
 }
 player.hp=Math.min(100,player.hp+24);
 grenadeCount=Math.min(grenadeCapacity(),grenadeCount+1);
 setNotice('补给已领取 · 弹药、生命与手雷',1.5);tone(480,.18,'triangle',.09,730);
}
function reload() {
 const item=currentGun(), rounds=currentRounds();
 if(mode!=='play'||reloadTime>0||rounds.mag>=item.capacity||rounds.reserve===0) return;
 reloadTime=item.reload;tone(135,.12,'triangle',.08,47);
}
function switchGun(index) {
 const list=ownedWeapons();
 if(mode!=='play'||index<0||index>=list.length||gun===index) return;
 gun=index;reloadTime=0;cooldown=Math.max(cooldown,.16);recoil=0;muzzle=0;
 tone(150,.09,'triangle',.06,65);
}
function traceShot(dx,dy,slope) {
 const wall=ray(player.x,player.y,dx,dy,yard3D?slope:null).dist;
 let target=null,targetDepth=wall,critical=false,armored=false;
 for(const z of enemies) {
  if(yard3D?.hasModels()) {
   const hit=hitModel(z,targetDepth,dx,dy,slope);
   if(hit) {target=z;targetDepth=hit.depth;critical=hit.critical;armored=hit.armored;}
   continue;
  }
  const x=z.x-player.x,y=z.y-player.y,distance=x*dx+y*dy;
  if(distance<.19||distance>=targetDepth) continue;
  const side=y*dx-x*dy,gunHeight=eye+pitch*W.height*distance/focal;
  const height=types[z.type].height,{canvas,pixels}=zombieFrame(z);
  const sx=Math.floor(canvas.width/2-side*canvas.height/height);
  const sy=Math.floor((1-gunHeight/height)*canvas.height);
  if(sx<0||sx>=canvas.width||sy<0||sy>=119||pixels[(sy*canvas.width+sx)*4+3]<160) continue;
  const headMargin=z.type==='boss'?7:z.type==='brute'?4:0;
  target=z;targetDepth=distance;critical=sy<=40&&sx>=25-headMargin&&sx<=54+headMargin;
  const facing=z.yaw??Math.atan2(-y,-x);
  armored=z.type==='shield'&&sy>=43&&sy<=93&&Math.abs(sx-40)<22&&(-x*Math.cos(facing)-y*Math.sin(facing))>Math.hypot(x,y)*.52;
 }
 return {target,depth:targetDepth,critical,armored};
}
function fire() {
 if(mode!=='play'||cooldown>0||reloadTime>0) return;
 const item=currentGun(), rounds=currentRounds();
 if(!rounds) return;
 if(rounds.mag===0) {reload();if(!reloadTime) {tone(80,.055,'square',.035,50);cooldown=.23;}return;}
 rounds.mag--;cooldown=item.delay;recoil=Math.min(.18,recoil+item.kick*(aiming?.64:1));muzzle=.057;
 const hits=new Map(),pellets=item.pellets||1;
 for(let pellet=0;pellet<pellets;pellet++) {
  const spreadX=(Math.random()*2-1)*(item.spread||0)*(aiming?.32:1);
  const spreadY=(Math.random()*2-1)*(item.spread||0)*(aiming?.32:1)*.55;
  const angle=player.angle+spreadX;
  const dx=Math.cos(angle),dy=Math.sin(angle);
  const slope=pitch*W.height/focal+spreadY;
  const hit=traceShot(dx,dy,slope);
  if(!hit.target) continue;
  const acc=hits.get(hit.target)||{damage:0,critical:false,armored:false};
  acc.damage+=item.damage*(hit.armored?.29:hit.critical?item.headMultiplier:1);
  acc.critical=acc.critical||hit.critical;
  acc.armored=acc.armored||hit.armored;
  hits.set(hit.target,acc);
 }
 shotSound(item.kind);
 runShots++;
 if(!hits.size) return;
 runHits++;
 tone(760,.035,'square',.011,680);
 let anyCritical=false,anyArmored=false,killed=0,killedElite=false,killedBoss=false;
 const bomberBursts=[];
 for(const [target,hit] of hits) {
  target.hp-=hit.damage;target.flash=hit.armored?.045:.12;
  bloodBurst(target.x,target.y,1.12,target.x-player.x,target.y-player.y,hit.critical?14:8,1.25);
  anyCritical=anyCritical||hit.critical;anyArmored=anyArmored||hit.armored;
  if(target.hp<=0) {
   killEnemy(target,Math.atan2(target.y-player.y,target.x-player.x));kills++;killed++;
   const gain=killValue(target.type,hit.critical)*(target.elite?3:1);
   earn(gain);killedElite=killedElite||target.elite;killedBoss=killedBoss||target.boss;
   if(target.boss) runBossKills++;
   else if(target.elite) runEliteKills++;
   if(target.boss) setNotice((target.bossName||'暴君')+'击倒 · 军费 +₡'+gain,2.2);
   else if(target.elite) setNotice('精英感染者击倒 · 军费 +₡'+gain,1.6);
   if(target.type==='bomber') bomberBursts.push({x:target.x,y:target.y});
   tone(hit.critical?530:270,.11,'triangle',.08,110);
  }
 }
 hitTime=.17;headshot=anyCritical;
 if(anyCritical) runHeadshots++;
 if(anyArmored) tone(368,.11,'triangle',.15,106);
 for(const burst of bomberBursts) explodeGrenade(burst);
 hitFeedback(anyCritical,killed>0,anyArmored,killedElite,killedBoss);
}
function melee() {
 if(mode!=='play'||meleeCooldown>0) return;
 meleeCooldown=.72;meleeFlash=.2;recoil=Math.min(.18,recoil+.04);
 const dx=Math.cos(player.angle),dy=Math.sin(player.angle);
 let hit=0,killed=0,killedElite=false,killedBoss=false;
 const bomberBursts=[];
 for(const z of [...enemies]) {
  const vx=z.x-player.x,vy=z.y-player.y,dist=Math.hypot(vx,vy);
  if(dist>1.75||!visible(player.x,player.y,z.x,z.y)) continue;
  if((vx*dx+vy*dy)/Math.max(.01,dist)<.3) continue;
  z.hp-=78;z.flash=.2;hit++;
  bloodBurst(z.x,z.y,1.05,z.x-player.x,z.y-player.y,7,.9);
  const push=.4*Math.max(0,1-dist/2);
  const nx=z.x+vx/Math.max(.01,dist)*push,ny=z.y+vy/Math.max(.01,dist)*push;
  if(fits(nx,z.y,.2)) z.x=nx;
  if(fits(z.x,ny,.2)) z.y=ny;
  if(z.hp<=0) {
   killEnemy(z,Math.atan2(z.y-player.y,z.x-player.x));kills++;killed++;runMeleeKills++;
   const gain=killValue(z.type,false)*(z.elite?3:1);
   earn(gain);killedElite=killedElite||z.elite;killedBoss=killedBoss||z.boss;
   if(z.boss) runBossKills++;else if(z.elite) runEliteKills++;
   if(z.type==='bomber') bomberBursts.push({x:z.x,y:z.y});
  }
 }
 for(const burst of bomberBursts) explodeGrenade(burst);
 tone(135,.13,'square',.075,62);
 if(hit) {
  hitTime=.17;headshot=false;
  hitFeedback(false,killed>0,false,killedElite,killedBoss);
 } else setNotice('近战落空',.5);
}
function throwGrenade() {
 if(mode!=='play'||grenadeCooldown>0||grenadeCount<=0) return;
 grenadeCount--;grenadeCooldown=.65;
 const dx=Math.cos(player.angle),dy=Math.sin(player.angle);
 const sx=player.x+dx*.38,sy=player.y+dy*.38;
 grenadeLive.push({
  x:fits(sx,sy,.12)?sx:player.x,y:fits(sx,sy,.12)?sy:player.y,z:floorAt(sx,sy)+1.25,
  vx:dx*6.6,vy:dy*6.6,vz:3.1+pitch*4.2,fuse:1.25
 });
 tone(380,.12,'triangle',.055,170);
 setNotice('手雷已投出 · G / 投雷键',.8);
}
function explosionSound() {
 if(!audio||muted||!noise) return;
 const source=audio.createBufferSource(),filter=audio.createBiquadFilter(),gain=audio.createGain(),now=audio.currentTime;
 source.buffer=noise;filter.type='lowpass';filter.frequency.setValueAtTime(1500,now);
 filter.frequency.exponentialRampToValueAtTime(180,now+.55);
 gain.gain.setValueAtTime(.55,now);gain.gain.exponentialRampToValueAtTime(.006,now+.6);
 source.connect(filter).connect(gain).connect(audioMaster);source.start();
 tone(62,.7,'sawtooth',.28,22);
}
function detonateBomber(z) {
 const index=enemies.indexOf(z);if(index<0) return;
 killEnemy(z,Math.atan2(z.y-player.y,z.x-player.x));kills++;
 earn(killValue('bomber',false)*(z.elite?3:1));
 if(z.elite) runEliteKills++;
 explodeGrenade({x:z.x,y:z.y});
}
function explodeGrenade(g) {
 explosions.push({x:g.x,y:g.y,t:.55,max:.55});
 blast=.95;explosionSound();
 const radius=4.3,killed=[];
 for(const z of [...enemies]) {
  const d=Math.hypot(z.x-g.x,z.y-g.y);
  if(d>radius||!visible(g.x,g.y,z.x,z.y)) continue;
  z.hp-=230*(1+.15*equipmentLevel('grenadeDamage'))*(1-d/(radius+.9));z.flash=.2;
  bloodBurst(z.x,z.y,1.02,z.x-g.x,z.y-g.y,9,1.3);
  if(z.hp<=0) {
   killEnemy(z,Math.atan2(z.y-g.y,z.x-g.x));kills++;killed.push(z);runGrenadeKills++;
   if(z.boss) runBossKills++;else if(z.elite) runEliteKills++;
   earn(killValue(z.type,false)*(z.elite?3:1));
  }
 }
 const pd=Math.hypot(player.x-g.x,player.y-g.y);
 if(pd<3.4) damagePlayer(Math.round(30*(1-pd/4)),'爆炸冲击',{x:g.x,y:g.y});
 if(killed.length) {
  hitTime=.17;headshot=false;
  hitFeedback(false,true,false,killed.some(z=>z.elite),killed.some(z=>z.boss));
 }
}
function updateGrenades(dt) {
 grenadeCooldown=Math.max(0,grenadeCooldown-dt);blast=Math.max(0,blast-dt*2.4);
 for(let i=grenadeLive.length-1;i>=0;i--) {
  const g=grenadeLive[i];g.fuse-=dt;g.vz-=9.8*dt;
  const nx=g.x+g.vx*dt,ny=g.y+g.vy*dt;
  if(fits(nx,g.y,.1)) g.x=nx; else {g.vx*=-.35;g.vy*=.8;}
  if(fits(g.x,ny,.1)) g.y=ny; else {g.vy*=-.35;g.vx*=.8;}
  g.z+=g.vz*dt;
  const ground=floorAt(g.x,g.y);
  if(g.z<ground+.12) {g.z=ground+.12;g.vz*=-.42;g.vx*=.84;g.vy*=.84;if(Math.abs(g.vz)<.7)g.vz=0;}
  if(g.fuse<=0) {grenadeLive.splice(i,1);explodeGrenade(g);}
 }
 for(let i=explosions.length-1;i>=0;i--) {
  explosions[i].t-=dt;
  if(explosions[i].t<=0) explosions.splice(i,1);
 }
}
function activateAudio() {
 if(muted) return;
 try {
  if(!audio) {
   audio=new (window.AudioContext||window.webkitAudioContext)();
   noise=audio.createBuffer(1,Math.ceil(audio.sampleRate*.22),audio.sampleRate);
   const data=noise.getChannelData(0);
   for(let i=0;i<data.length;i++) data[i]=(Math.random()*2-1)*(1-i/data.length);
  }
  if(!audioMaster) {audioMaster=audio.createGain();audioMaster.gain.value=muted?0:masterVolume;audioMaster.connect(audio.destination);}
  audioMaster.gain.value=muted?0:masterVolume;
  if(window.DawnAudio) {
   DawnAudio.setMuted(muted);
   DawnAudio.setMusicVolume(musicVolume);
   DawnAudio.attach(audio,audioMaster);
  }
  audio.resume().catch(()=>{});
 } catch {}
}
/* 音乐跟随界面状态：主菜单/战斗切换曲目，暂停与战术地图只压低，
   结束或回菜单淡出。重复调用不会重新起音。 */
function syncMusicForMode() {
 const layer=window.DawnAudio;
 if(!layer) return;
 if(mode==='menu') {layer.setDuck(false);layer.playMusic('menu');}
 else if(mode==='play') {layer.setDuck(false);layer.playMusic('field');}
 else if(mode==='pause'||mode==='map') {layer.setDuck(true);}
 else {layer.setDuck(false);layer.playMusic(null);}
}
function ambientNoise() {
 if(ambientBuffer) return ambientBuffer;
 ambientBuffer=audio.createBuffer(1,Math.ceil(audio.sampleRate*2),audio.sampleRate);
 const data=ambientBuffer.getChannelData(0);
 let last=0;
 for(let i=0;i<data.length;i++) {
  const white=Math.random()*2-1;
  last=last*.94+white*.06;
  data[i]=last*.8+white*.2;
 }
 return ambientBuffer;
}
function stopAmbience() {
 if(!ambience) return;
 try {
  if(ambience.timer) clearTimeout(ambience.timer);
  for(const node of ambience.sources) {try {node.stop();} catch {}}
  const now=audio.currentTime;
  ambience.gain.gain.cancelScheduledValues(now);
  ambience.gain.gain.setValueAtTime(ambience.gain.gain.value,now);
  ambience.gain.gain.linearRampToValueAtTime(0,now+.35);
  const gain=ambience.gain;
  setTimeout(()=>{try {gain.disconnect();} catch {}},500);
 } catch {}
 ambience=null;
}
function ambientLoop(kind,filterType,freq,level,destination) {
 const source=audio.createBufferSource();source.buffer=ambientNoise();source.loop=true;
 const filter=audio.createBiquadFilter();filter.type=filterType;filter.frequency.value=freq;
 const gain=audio.createGain();gain.gain.value=level;
 source.connect(filter).connect(gain).connect(destination);source.start();
 return [source,filter,gain];
}
function startAmbience() {
 stopAmbience();
 if(!audio||muted) return;
 const kind=MAP.theme.ambientSound||'yard';
 const master=audio.createGain();master.gain.value=0;master.connect(audioMaster);
 const sources=[];let timer=null;
 if(kind==='rain') {
  sources.push(...ambientLoop('rain','lowpass',1450,.040,master));
  sources.push(...ambientLoop('rain','lowpass',260,.024,master));
 } else if(kind==='subway') {
  sources.push(...ambientLoop('subway','bandpass',420,.012,master));
  const osc=audio.createOscillator(),g=audio.createGain();
  osc.type='sine';osc.frequency.value=118;g.gain.value=.010;
  osc.connect(g).connect(master);osc.start();sources.push(osc,g);
  const osc2=audio.createOscillator(),g2=audio.createGain();
  osc2.type='sine';osc2.frequency.value=236;g2.gain.value=.004;
  osc2.connect(g2).connect(master);osc2.start();sources.push(osc2,g2);
 } else if(kind==='tunnel') {
  sources.push(...ambientLoop('tunnel','lowpass',240,.035,master));
  const drip=()=>{
   if(!ambience) return;
   const now=audio.currentTime,osc=audio.createOscillator(),g=audio.createGain();
   osc.type='sine';osc.frequency.setValueAtTime(760+Math.random()*360,now);
   osc.frequency.exponentialRampToValueAtTime(220,now+.18);
   g.gain.setValueAtTime(.035,now);g.gain.exponentialRampToValueAtTime(.001,now+.22);
   osc.connect(g).connect(master);osc.start();osc.stop(now+.24);
   ambience.timer=setTimeout(drip,1200+Math.random()*3200);
  };
  timer=setTimeout(drip,900+Math.random()*1500);
 } else if(kind==='hospital') {
  sources.push(...ambientLoop('hospital','bandpass',520,.008,master));
  const osc=audio.createOscillator(),g=audio.createGain();
  osc.type='sine';osc.frequency.value=122;g.gain.value=.007;
  osc.connect(g).connect(master);osc.start();sources.push(osc,g);
  const beep=()=>{
   if(!ambience) return;
   const now=audio.currentTime,o=audio.createOscillator(),gg=audio.createGain();
   o.type='sine';o.frequency.value=880;gg.gain.setValueAtTime(.012,now);
   gg.gain.exponentialRampToValueAtTime(.001,now+.16);
   o.connect(gg).connect(master);o.start();o.stop(now+.18);
   ambience.timer=setTimeout(beep,5200+Math.random()*7800);
  };
  timer=setTimeout(beep,3200+Math.random()*4000);
 } else if(kind==='prison') {
  sources.push(...ambientLoop('prison','bandpass',610,.026,master));
  sources.push(...ambientLoop('prison','lowpass',180,.018,master));
  const clang=()=>{
   if(!ambience) return;
   const now=audio.currentTime,o=audio.createOscillator(),g=audio.createGain();
   o.type='triangle';o.frequency.setValueAtTime(180,now);
   o.frequency.exponentialRampToValueAtTime(72,now+.5);
   g.gain.setValueAtTime(.020,now);g.gain.exponentialRampToValueAtTime(.001,now+.55);
   o.connect(g).connect(master);o.start();o.stop(now+.6);
   ambience.timer=setTimeout(clang,6000+Math.random()*9000);
  };
  timer=setTimeout(clang,3800+Math.random()*5000);
 } else {
  sources.push(...ambientLoop('yard','lowpass',1300,.030,master));
 }
 ambience={gain:master,sources,timer};
 const now=audio.currentTime;
 master.gain.linearRampToValueAtTime(1,now+1.1);
}
function tone(freq,length,type,volume,end) {
 if(!audio||muted) return;
 const oscillator=audio.createOscillator(),gain=audio.createGain(),now=audio.currentTime;
 oscillator.type=type;oscillator.frequency.setValueAtTime(freq,now);
 oscillator.frequency.exponentialRampToValueAtTime(end,now+length);
 gain.gain.setValueAtTime(volume,now);gain.gain.exponentialRampToValueAtTime(.001,now+length);
 oscillator.connect(gain).connect(audioMaster);oscillator.start();oscillator.stop(now+length);
}
const footstepSurfaces={
 yard:[910,.123],subway:[730,.105],tunnel:[540,.143],hospital:[1170,.093],prison:[660,.134]
};
function footstep(volume,pan,muffled,rate,beat) {
 const [cutoff,length]=footstepSurfaces[selectedMap],now=audio.currentTime;
 const source=audio.createBufferSource(),filter=audio.createBiquadFilter(),gain=audio.createGain();
 source.buffer=noise;source.playbackRate.value=rate;
 filter.type='lowpass';filter.frequency.value=muffled?cutoff*.43:cutoff;filter.Q.value=.75;
 gain.gain.setValueAtTime(.001,now);
 gain.gain.exponentialRampToValueAtTime(Math.max(.001,volume),now+.014);
 gain.gain.exponentialRampToValueAtTime(.001,now+length);
 const panNode=typeof audio.createStereoPanner==='function'?audio.createStereoPanner():null;
 source.connect(filter).connect(gain);
 if(panNode) {panNode.pan.value=pan;gain.connect(panNode).connect(audioMaster);}
 else gain.connect(audioMaster);
 source.onended=()=>{source.disconnect();filter.disconnect();gain.disconnect();panNode?.disconnect();};
 source.start(now,beat%3*.019);
 source.stop(now+length);
}
function enemyFootstep(z,distance,beat) {
 const dx=(z.x-player.x)/distance,dy=(z.y-player.y)/distance;
 const pan=clamp((dy*Math.cos(player.angle)-dx*Math.sin(player.angle))*.92,-.92,.92);
 const clear=ray(player.x,player.y,dx,dy,0).dist>distance-.05;
 const heavy=z.type==='brute'||z.type==='boss'||z.type==='shield';
 const rate=z.type==='runner'?1.20:heavy?.72:1;
 const volume=(heavy?.17:.13)*(clear?1:.34)/(1+distance*distance*.12);
 footstep(volume,pan,!clear,rate,beat);
}
function shotSound(kind) {
 /* 开火反馈改由 js/audio.js 播放本地原创非武器拟音；不根据真实枪种
    模拟声学特征。样本可由 audio.js 随机轮换并做轻微音量变化。 */
 if(muted||!audio) return;
 if(window.DawnAudio) DawnAudio.fire(kind);
}
function turnZombie(z,x,y,dt) {
 const target=Math.atan2(y-z.y,x-z.x);
 const angle=z.yaw??target;
 const delta=Math.atan2(Math.sin(target-angle),Math.cos(target-angle));
 z.yaw=angle+delta*Math.min(1,dt*12);
}
function damagePlayer(amount,message='',source=null) {
 wounded=.85;damageTime=.95;
 amount=Math.max(1,Math.round(amount*(1-.08*equipmentLevel('armor'))));
 if(source) damageDir=Math.atan2(source.y-player.y,source.x-player.x);
 runDamage+=Math.min(player.hp,amount);
 player.hp=Math.max(0,player.hp-amount);
 tone(100,.21,'sawtooth',.105,29);
 if(player.hp===0) {
  if(story) {
   const chapter=STORY_CHAPTERS[story.chapter];
   modal('over','信号中断 / KIA','小队失去意识','在「'+chapter.title+'」中倒下。感染者围了上来，但破晓还没有到。','重新部署',true,()=>startStory(storyChapter));
  } else {
   modal('over','信号中断 / KIA','防线失守','抵达第 '+wave+' 波 · 击倒 '+kills+' 名感染者。本次军费 ₡'+runCredits+' · 总计 ₡'+credits,'重新部署',true);
  }
  return;
 }
 if(message) setNotice(message,1.05);
}
function updateAcid(dt) {
 for(let i=acidShots.length-1;i>=0;i--) {
  const a=acidShots[i],travel=6.4*dt;
  const wall=ray(a.x,a.y,a.dx,a.dy).dist;
  const nearest=clamp((player.x-a.x)*a.dx+(player.y-a.y)*a.dy,0,Math.min(wall,travel));
  a.life-=dt;
  if(Math.hypot(player.x-a.x-a.dx*nearest,player.y-a.y-a.dy*nearest)<.34&&visible(a.x,a.y,player.x,player.y)) {
   acidShots.splice(i,1);damagePlayer(14*(a.elite?1.3:1),'被酸液击中',{x:a.x,y:a.y});
   if(mode!=='play') return;
  } else if(a.life<=0||wall<=travel) {
   acidShots.splice(i,1);
  } else {
   a.x+=a.dx*travel;a.y+=a.dy*travel;
  }
 }
}
function specialAttack(z,dist,dt) {
 if(z.boss) {
  z.specialCooldown=Math.max(0,(z.specialCooldown??0)-dt);
  const inRange=dist<5.4&&visible(z.x,z.y,player.x,player.y);
  if(z.specialWindup>0) {
   if(!inRange) {z.specialWindup=0;z.specialCooldown=.8;return false;}
   turnZombie(z,player.x,player.y,dt);
   z.specialWindup=Math.max(0,z.specialWindup-dt);
   if(z.specialWindup>0) return true;
   z.specialCooldown=6.2;z.attackPose=.5;blast=.5;
   explosions.push({x:z.x,y:z.y,t:.5,max:.5});
   tone(58,.5,'sawtooth',.18,26);
   if(dist<4.4) damagePlayer(Math.round(24*(z.damageScale||1)),'暴君震荡',{x:z.x,y:z.y});
   return true;
  }
  if(z.specialCooldown===0&&inRange) {
   z.specialWindup=.72;z.specialCooldown=.5;
   tone(70,.28,'triangle',.12,48);
   return true;
  }
  return false;
 }
 const spit=z.type==='spitter';
 if(!spit&&z.type!=='screamer') return false;
 z.specialCooldown=Math.max(0,(z.specialCooldown??0)-dt);
 const inRange=dist>=(spit?2.1:.84)&&dist<=(spit?9.5:7)&&visible(z.x,z.y,player.x,player.y);
 if(!inRange) {
  if(z.specialWindup>0) {
   // 目标被墙挡住或离开射程：取消本次蓄力，短暂宽限后再判断。
   z.specialWindup=0;z.specialAim=null;z.specialCooldown=.55;
  }
  return false;
 }
 if(z.specialWindup>0) {
  if(spit&&z.specialAim) turnZombie(z,z.x+z.specialAim.dx,z.y+z.specialAim.dy,dt);
  else turnZombie(z,player.x,player.y,dt);
  z.specialWindup=Math.max(0,z.specialWindup-dt);
  if(z.specialWindup>0) return true;
  z.specialCooldown=spit?2.85:6.8;
  z.attackPose=.36;
  if(spit) {
   // 只使用起手瞬间锁定的方向；蓄力中玩家横移即可离开酸液路径。
   const fallback=Math.hypot(player.x-z.x,player.y-z.y)||1;
   const dx=z.specialAim?.dx??(player.x-z.x)/fallback,dy=z.specialAim?.dy??(player.y-z.y)/fallback;
   z.specialAim=null;
   acidShots.push({x:z.x+dx*.25,y:z.y+dy*.25,dx,dy,life:1.85,elite:z.elite});
   tone(290,.16,'sawtooth',.083,75);
  } else {
   let boosted=false;
   for(const other of enemies) {
    if(other===z||other.type==='screamer'||Math.hypot(z.x-other.x,z.y-other.y)>5||!mutuallyVisible(z,other)) continue;
    other.rage=3.4;boosted=true;
   }
   if(boosted) setNotice('尖啸者强化了附近感染者',1.25);
   tone(610,.32,'sawtooth',.095,180);
  }
  return true;
 }
 const canShriek=!spit&&enemies.some(a=>a!==z&&a.type!=='screamer'&&Math.hypot(z.x-a.x,z.y-a.y)<5&&mutuallyVisible(z,a));
 if(z.specialCooldown===0&&(spit||canShriek)&&specialGate[z.type]<=0) {
  turnZombie(z,player.x,player.y,dt);
  z.specialWindup=spit?.55:.60;
  z.specialAim=spit?{dx:(player.x-z.x)/dist,dy:(player.y-z.y)/dist}:null;
  specialGate[z.type]=spit?.24:.30;
  tone(spit?168:310,.20,'triangle',.07,spit?240:670);
  return true;
 }
 if(spit&&dist>=3.2) {turnZombie(z,player.x,player.y,dt);return true;}
 return false;
}

/* z is a height above the actor's local floor. Every caller passes a relative
   height; the floor is added exactly once here. */
function bloodBurst(x,y,z,dx,dy=0,count=10,power=1) {
 const ground=floorAt(x,y);
 z=Math.max(ground+.05,ground+(Number.isFinite(z)?z:1.0));
 const length=Math.hypot(dx,dy)||1,ux=dx/length,uy=dy/length;
 for(let i=0;i<count;i++) {
  const angle=Math.random()*TAU,spread=.4+Math.random()*1.8;
  const px=x+(Math.random()-.5)*.2,py=y+(Math.random()-.5)*.2;
  if(!fits(px,py,.01)) continue;
  bloodMotes.push({
   x:px,y:py,z:z+(Math.random()-.35)*.55,
   vx:ux*power*(.55+Math.random()*1.5)+Math.cos(angle)*spread,
   vy:uy*power*(.55+Math.random()*1.5)+Math.sin(angle)*spread,
   vz:.55+Math.random()*2.3*power,
   life:.45+Math.random()*.55,maxLife:1,size:.018+Math.random()*.03,map:selectedMap
  });
 }
 bloodDebug.motesSpawned+=count;
 if(bloodMotes.length>460) bloodMotes.splice(0,bloodMotes.length-460);
}
function killEnemy(z,dir) {
 const index=enemies.indexOf(z);
 if(index<0) return false;
 enemies.splice(index,1);
 z.dead=true;z.deathT=0;z.deathDir=dir??z.yaw??0;z.deathHold=7+Math.random()*4;z.flash=0;z.attackPose=0;z.specialWindup=0;
 corpses.push(z);
 if(corpses.length>22) {
  let far=0,farDistance=-1;
  for(let i=0;i<corpses.length;i++) {
   const d=Math.hypot(corpses[i].x-player.x,corpses[i].y-player.y);
   if(d>farDistance) {farDistance=d;far=i;}
  }
  corpses.splice(far,1);
 }
 bloodBurst(z.x,z.y,1.08,z.x-player.x,z.y-player.y,20,1.55);
 bloodPools.push({x:z.x,y:z.y,elev:floorAt(z.x,z.y),size:.52+Math.random()*.42,life:26,maxLife:26,map:selectedMap});
 if(bloodPools.length>28) bloodPools.splice(0,bloodPools.length-28);
 return true;
}
function updateBlood(dt) {
 const mapId=selectedMap;
 for(let i=bloodMotes.length-1;i>=0;i--) {
  const p=bloodMotes[i];
  if(p.map&&p.map!==mapId) {bloodMotes.splice(i,1);continue;}
  p.life-=dt;p.vz-=9.8*dt;
  const dx=p.vx*dt,dy=p.vy*dt,stepCount=Math.max(1,Math.ceil(Math.hypot(dx,dy)/.12));
  // Sweep the motion in short segments. Even a slow or suspended browser frame
  // cannot skip through a full wall cell to a walkable tile on the other side.
  let blocked=false;
  for(let step=0;step<stepCount;step++){
   const nx=p.x+dx/stepCount,ny=p.y+dy/stepCount,nz=p.z+p.vz*dt/stepCount;
   const ground=bloodMoteSurface(nx,ny),from=bloodMoteSurface(p.x,p.y);
   const landing=nz<=ground+.035&&ground<=from+.035;
   if(bloodMoteBlocked(nx,ny,landing?ground+.055:nz)){blocked=true;break;}
   p.x=nx;p.y=ny;p.z=nz;
   if(landing){
    p.z=ground+.025;p.vx=p.vy=p.vz=0;p.life=Math.min(p.life,.34);
    bloodDebug.motesGrounded++;break;
   }
   const ceiling=bloodCeilingAt(p.x,p.y);
   if(p.z>ceiling-.05){p.z=ceiling-.05;p.vz=Math.min(0,p.vz);bloodDebug.motesCeiling++;}
  }
  if(blocked){p.vx=p.vy=p.vz=0;p.life=Math.min(p.life,.06);bloodDebug.motesBlocked++;}
  if(p.life<=0) bloodMotes.splice(i,1);
 }
 for(let i=bloodPools.length-1;i>=0;i--) {
  const pool=bloodPools[i];
  if(pool.map&&pool.map!==mapId) {bloodPools.splice(i,1);continue;}
  pool.life-=dt;
  if(pool.life<=0) bloodPools.splice(i,1);
 }
 for(let i=tracers.length-1;i>=0;i--) {
  tracers[i].life-=dt;
  if(tracers[i].life<=0) tracers.splice(i,1);
 }
 for(let i=corpses.length-1;i>=0;i--) {
  const corpse=corpses[i];corpse.deathT=(corpse.deathT??0)+dt;
  if(corpse.deathT>(corpse.deathHold??8)+1.5) corpses.splice(i,1);
 }
}
/* Tracers stay a 2D effect, but each segment is only drawn while the world
   ray from the camera to that point is clear. No gameplay data is changed. */
function paintTracers(view,dx,dy,look,w,h) {
 bloodDebug.tracersDrawn=0;bloodDebug.tracersOccluded=0;
 if(!tracers.length||mode==='menu') return;
 ctx.save();
 ctx.globalCompositeOperation='lighter';
 for(const tracer of tracers) {
  const samples=8,points=[];
  for(let s=0;s<=samples;s++) {
   const t=s/samples;
   const wx=tracer.x1+(tracer.x2-tracer.x1)*t,wz=tracer.y1+(tracer.y2-tracer.y1)*t;
   const wzH=tracer.z1+(tracer.z2-tracer.z1)*t;
   const ax=wx-view.x,az=wz-view.y,forward=ax*dx+az*dy;
   if(forward<.3||!visible(view.x,view.y,wx,wz)) {points.push(null);continue;}
   points.push({
    x:w/2+(az*dx-ax*dy)*focal/forward,
    y:h*(.5+look)+(eye-wzH)*focal/forward
   });
  }
  const alpha=clamp(tracer.life/tracer.maxLife,0,1);
  ctx.strokeStyle='rgba(255,236,186,'+(alpha*.85)+')';
  ctx.lineWidth=Math.max(1,2.2*alpha);
  let drew=false;
  for(let s=0;s<samples;s++) {
   const a=points[s],b=points[s+1];
   if(!a||!b) continue;
   ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();drew=true;
  }
  const tip=points[samples];
  if(tip) {
   ctx.fillStyle='rgba(255,210,120,'+(alpha*.5)+')';
   ctx.beginPath();ctx.arc(tip.x,tip.y,2.6*alpha+1,0,TAU);ctx.fill();
  }
  if(drew) bloodDebug.tracersDrawn++;else bloodDebug.tracersOccluded++;
 }
 ctx.restore();
}
/* WebGL path: ground decals and motes are drawn inside yard3D with the real
   depth buffer, so this only retains the tracer overlay. */
function paintBlood(view,dx,dy,look,w,h) {
 if(mode==='menu') return;
 paintTracers(view,dx,dy,look,w,h);
}
/* Canvas fallback: the raycast depth buffer is used to cut every ground stain
   and mote at the first wall. Nothing is ever painted over a wall column. */
function paintBloodFallback(view,dx,dy,look,w,h) {
 bloodDebug.fallbackPools=0;bloodDebug.fallbackMotes=0;bloodDebug.fallbackOccluded=0;
 if(mode==='menu') return;
 if(!bloodPools.length&&!bloodMotes.length) return;
 const useDepth=!!(depth&&depth.length);
 ctx.save();
 const strip=w>720?2:1;
 for(const pool of bloodPools) {
  if(pool.map&&pool.map!==selectedMap) continue;
  const wx=pool.x-view.x,wz=pool.y-view.y,forward=wx*dx+wz*dy;
  if(forward<.5||forward>30) continue;
  if(!visible(view.x,view.y,pool.x,pool.y)) {bloodDebug.fallbackOccluded++;continue;}
  const sx=w/2+(wz*dx-wx*dy)*focal/forward;
  const sy=h*(.5+look)+(eye-(pool.elev||0)-.01)*focal/forward;
  const radius=Math.max(1,pool.size*focal/forward);
  if(sx+radius<0||sx-radius>w) continue;
  const alpha=clamp(pool.life/6,0,.55);
  const x0=Math.max(0,Math.ceil(sx-radius)),x1=Math.min(w-1,Math.floor(sx+radius));
  const paintEllipse=(rx,ry,fade,color)=>{
   for(let x=x0;x<=x1;x+=strip) {
    const rel=(x+.5-sx)/rx;
    if(rel<=-1||rel>=1) continue;
    if(useDepth&&depth[x]<forward-.08) continue;
    const half=ry*Math.sqrt(1-rel*rel);
    if(half<.2) continue;
    const edge=clamp((1-Math.abs(rel))*3,0,1);
    ctx.fillStyle='rgba('+color+','+(alpha*fade*edge)+')';
    ctx.fillRect(x,sy-half,strip,half*2);
   }
  };
  paintEllipse(radius,radius*.36,1,'66,7,6');
  paintEllipse(radius*.58,radius*.2,.55,'124,13,10');
  bloodDebug.fallbackPools++;
 }
 for(const drop of bloodMotes) {
  if(drop.map&&drop.map!==selectedMap) continue;
  const wx=drop.x-view.x,wz=drop.y-view.y,forward=wx*dx+wz*dy;
  if(forward<.35||forward>26) continue;
  const sx=w/2+(wz*dx-wx*dy)*focal/forward;
  const sy=h*(.5+look)+(eye-drop.z)*focal/forward;
  if(sx<-10||sx>w+10||sy<-10||sy>h+10) continue;
  const column=clamp(Math.round(sx),0,w-1);
  if(useDepth&&depth[column]<forward+.02) {bloodDebug.fallbackOccluded++;continue;}
  const radius=clamp(drop.size*focal/forward,1,5);
  ctx.fillStyle='rgba(146,13,11,'+clamp(drop.life*1.7,0,.9)+')';
  ctx.beginPath();ctx.ellipse(sx,sy,radius*.72,radius*1.7,0,0,TAU);ctx.fill();
  bloodDebug.fallbackMotes++;
 }
 ctx.restore();
}
/* 导航标记只画在可见的下一段路点上；墙后/视野外改成屏幕边缘方向文字。
   不再绘制可穿墙的绿色光柱。 */
function paintNavMarker(view,dx,dy,look,w,h) {
 if(!story||!story.objective||story.holding||mode==='menu'||mode==='over') return;
 const point=storyNavGuidePoint();
 if(!point) return;
 const wx=point.x-view.x,wz=point.y-view.y;
 const forward=wx*dx+wz*dy,side=wz*dx-wx*dy;
 const distance=story.navDistance??Math.hypot(player.x-point.x,player.y-point.y);
 const seen=visible(view.x,view.y,point.x,point.y);
 const sx=forward>.01?w/2+side*focal/forward:w/2;
 const onScreen=forward>.9&&sx>w*.07&&sx<w*.93;
 if(seen&&onScreen) {
  const base=floorAt(point.x,point.y);
  const ground=h*(.5+look)+(eye-base)*focal/forward;
  const markY=h*(.5+look)+(eye-base-1.35)*focal/forward;
  const pulse=.5+.5*Math.sin(frames*.09);
  const size=clamp(115/forward,3,10)+pulse*1.5;
  ctx.save();
  ctx.strokeStyle='rgba(214,245,111,'+(.52+.3*pulse)+')';
  ctx.lineWidth=1.4;
  ctx.beginPath();ctx.moveTo(sx,markY-size);ctx.lineTo(sx+size,markY);ctx.lineTo(sx,markY+size);ctx.lineTo(sx-size,markY);ctx.closePath();ctx.stroke();
  ctx.fillStyle='rgba(214,245,111,'+(.16+.12*pulse)+')';ctx.fill();
  ctx.strokeStyle='rgba(214,245,111,'+(.18+.1*pulse)+')';
  ctx.beginPath();ctx.ellipse(sx,ground,Math.max(3,size*1.8),Math.max(1,size*.52),0,0,TAU);ctx.stroke();
  ctx.restore();
  return;
 }
 const rel=Math.atan2(side,forward);
 const edgeRight=forward<=.9||rel>=0;
 const ex=edgeRight?w-14:14,align=edgeRight?'right':'left';
 const ey=h*.5;
 const text=(forward<=.9?'◆':edgeRight?'▶':'◀')+' '+Math.round(distance)+'m';
 ctx.save();
 ctx.font='700 11px ui-monospace,monospace';ctx.textAlign=align;ctx.textBaseline='middle';
 const tw=ctx.measureText(text).width+12;
 const tx=edgeRight?ex-tw:ex;
 ctx.fillStyle='rgba(8,16,16,.58)';ctx.fillRect(tx,ey-10,tw,20);
 ctx.strokeStyle='rgba(214,245,111,.4)';ctx.lineWidth=1;ctx.strokeRect(tx+.5,ey-9.5,tw-1,19);
 ctx.fillStyle='rgba(220,246,150,.9)';ctx.fillText(text,edgeRight?ex-6:ex+6,ey);
 ctx.restore();
}

function update(dt) {
 /* Per-frame physics counters; render counters are refreshed in the draw
    pass. Both are exposed read-only through DawnwatchBloodDebug. */
 bloodDebug.motesSpawned=0;bloodDebug.motesBlocked=0;
 bloodDebug.motesGrounded=0;bloodDebug.motesCeiling=0;
 if(waveTime>0) {waveTime-=dt;if(waveTime<=0) nextWave();}
 if(spawnQueue.length) {
  spawnClock-=dt;
  if(spawnClock<=0) {spawn(spawnQueue.shift());spawnClock=Math.max(.35,1.05-wave*.073);}
 }
 cooldown=Math.max(0,cooldown-dt);muzzle=Math.max(0,muzzle-dt);
 meleeCooldown=Math.max(0,meleeCooldown-dt);meleeFlash=Math.max(0,meleeFlash-dt);
 heartbeatClock=Math.max(0,heartbeatClock-dt);
 if(player.hp>0&&player.hp<30&&heartbeatClock===0&&mode==='play') {tone(52,.16,'sine',.045,34);heartbeatClock=.82;}
 wounded=Math.max(0,wounded-dt*2.15);hitTime=Math.max(0,hitTime-dt);
 alarm=Math.max(0,alarm-dt);damageTime=Math.max(0,damageTime-dt);
 specialGate.spitter=Math.max(0,specialGate.spitter-dt);specialGate.screamer=Math.max(0,specialGate.screamer-dt);
 recoil*=Math.exp(-dt*13);noticeTime=Math.max(0,noticeTime-dt);
 if(reloadTime>0) {
  reloadTime=Math.max(0,reloadTime-dt);
  if(reloadTime===0) {
   const item=currentGun(),rounds=currentRounds(),amount=Math.min(item.capacity-rounds.mag,rounds.reserve);
   rounds.mag+=amount;rounds.reserve-=amount;tone(175,.08,'triangle',.065,92);
  }
 }
 if(keys.has('ArrowLeft')) player.angle-=2*dt;
 if(keys.has('ArrowRight')) player.angle+=2*dt;
 if(keys.has('ArrowUp')) pitch=clamp(pitch+dt*.45,-.3,.3);
 if(keys.has('ArrowDown')) pitch=clamp(pitch-dt*.45,-.3,.3);
 const hearing=!muted&&audio?.state==='running'&&noise;
 enemyStepCooldown=Math.max(0,enemyStepCooldown-dt);
 const forward=Number(keys.has('KeyW'))-Number(keys.has('KeyS'))-joyY;
 const strafe=Number(keys.has('KeyD'))-Number(keys.has('KeyA'))+joyX;
 const length=Math.hypot(forward,strafe), running=keys.has('ShiftLeft')||keys.has('ShiftRight');
 if(length>.01) {
  const speed=(running?3.9:3.2)*(aiming?.72:1)*dt/Math.max(1,length);
  const c=Math.cos(player.angle), s=Math.sin(player.angle);
  const x=player.x,y=player.y,beat=Math.floor(step/Math.PI);
  move(player,(forward*c-strafe*s)*speed,(forward*s+strafe*c)*speed,.23);
  step+=dt*(running?15:9);
  const newBeat=Math.floor(step/Math.PI);
  if(hearing&&newBeat!==beat&&(x!==player.x||y!==player.y)) {
   footstep(running?.047:.031,0,false,running?1.04:.91,newBeat);
  }
 } else step+=dt*1.3;
 updatePlayerVertical(dt);
 if(firing) fire();
 updateAcid(dt);
 updateGrenades(dt);
 updateBlood(dt);
 updateDialogue(dt);
 if(story) updateStory(dt);
 if(mode!=='play') return;
 updateNpcs(dt);
 routeClock-=dt;
 if(routeClock<=0) {routeClock=.23;updateRoute();}
 let approaching=null,approachDist=8,approachBeat=0;
 for(const z of enemies) {
  const kind=types[z.type], dist=Math.hypot(player.x-z.x,player.y-z.y);
  z.attack-=dt;z.flash=Math.max(0,z.flash-dt);z.attackPose=Math.max(0,(z.attackPose??0)-dt);
  z.rage=Math.max(0,(z.rage??0)-dt);
  if(z.type==='bomber'&&dist<1.55&&visible(z.x,z.y,player.x,player.y)) {
   detonateBomber(z);
   if(mode!=='play') return;
   continue;
  }
  if(specialAttack(z,dist,dt)) continue;
  if(dist<(z.boss?1.55:.83) && visible(z.x,z.y,player.x,player.y)) {
   turnZombie(z,player.x,player.y,dt);
   if(z.attack<=0) {
    z.attackPose=.36;
    z.attack=(z.boss?1.05:z.type==='brute'?1.2:.89)/((z.rage>0?1.22:1)*(z.elite?1.12:1));
    damagePlayer(kind.damage*(z.damageScale||1),'',{x:z.x,y:z.y});
    if(mode!=='play') return;
   }
   continue;
  }
  const radius=z.type==='brute'||z.type==='shield'?.27:.2;
  let tx=player.x,ty=player.y;
  if(!walkableLine(z.x,z.y,tx,ty,radius,.65)||!visible(z.x,z.y,tx,ty)) {
   const gx=Math.floor(z.x),gy=Math.floor(z.y),next=route[gy*columns+gx];
   if(next===undefined||next<0) continue;
   tx=next%columns+.5;ty=Math.floor(next/columns)+.5;
   if(!walkableLine(z.x,z.y,tx,ty,radius)) {tx=gx+.5;ty=gy+.5;}
  }
  turnZombie(z,tx,ty,dt);
  const length=Math.max(.01,Math.hypot(tx-z.x,ty-z.y));
  let dx=(tx-z.x)/length,dy=(ty-z.y)/length;
  for(const other of enemies) {
   if(other===z) continue;
   const sx=z.x-other.x,sy=z.y-other.y,between=Math.hypot(sx,sy);
   if(between>.025 && between<.53) {dx+=sx*(.53-between)*2.8;dy+=sy*(.53-between)*2.8;}
  }
  const speed=kind.speed*(z.rage>0?1.36:1)*(z.speedScale||1);
  const distance=Math.min(length,speed*dt);
  const x=z.x,y=z.y;
  move(z,dx*distance,dy*distance,radius);
  if(Math.hypot(z.x-x,z.y-y)<distance*.3) {
   move(z,(tx-z.x)/length*distance,(ty-z.y)/length*distance,radius);
  }
  const beat=Math.floor(z.anim/3);
  z.anim+=dt*speed*4.4;
  const nextBeat=Math.floor(z.anim/3);
  if(hearing&&enemyStepCooldown===0&&nextBeat!==beat&&dist>.55&&dist<approachDist&&(x!==z.x||y!==z.y)) {
   approaching=z;approachDist=dist;approachBeat=nextBeat;
  }
 }
 if(approaching) {
  enemyFootstep(approaching,Math.hypot(approaching.x-player.x,approaching.y-player.y),approachBeat);
  enemyStepCooldown=.105;
 }
 if(!story && waveTime<=0 && !spawnQueue.length && !enemies.length) waveCleared();
}

function zombiePose(z,view,advance=0) {
 const friendly=!!z.friendly, squad=z.squad||{}, qin=friendly&&squad.id==='qin', lin=friendly&&squad.id==='lin', qi=friendly&&squad.id==='qi';
 const kind=z.kind||types[z.type], heavy=!friendly&&(z.type==='brute'||z.type==='boss'), quick=!friendly&&z.type==='runner';
 const shield=z.type==='shield',spitter=z.type==='spitter',screamer=z.type==='screamer',bomber=z.type==='bomber';
 const scale=kind.height/1.75, width=(heavy?1.26:shield?1.12:quick||spitter?.89:1)*(friendly?(squad.build||1):1);
 const hair=friendly?(squad.hairColor||[.09,.08,.07]):[0,0,0], accent=friendly?(squad.accentColor||[.7,.7,.7]):[0,0,0];
 const yaw=z.yaw??Math.atan2(view.y-z.y,view.x-z.x);
 const fz=Math.sin(yaw),fx=Math.cos(yaw),rx=-fz,rz=fx;
 const phase=((z.anim??0)+advance)*TAU/6, stride=Math.sin(phase);
 const attack=Math.max(0,z.attackPose??0),reach=Math.sin(attack/.36*Math.PI)*.18;
 const bob=Math.cos(2*phase)*.012, tilt=z.flash>0?Math.min(.045,z.flash*.36):0;
 const lean=friendly?.012:(spitter?.165:quick?.13:heavy?.088:.095);
 const skin=friendly?(z.skinColor||[.52,.44,.35]):(spitter?[.43,.48,.315]:screamer?[.46,.395,.37]:heavy?[.40,.39,.34]:quick?[.48,.47,.41]:[.516,.502,.425]);
 const cloth=friendly?(z.clothColor||[.24,.28,.24]):(shield?[.155,.206,.245]:spitter?[.43,.369,.218]:screamer?[.37,.181,.174]:heavy?[.20,.227,.215]:quick?[.235,.302,.301]:[.345,.312,.255]);
 const shadowCloth=friendly?[.13,.14,.14]:(heavy?[.14,.16,.17]:quick?[.21,.205,.171]:[.255,.225,.18]);
 const pants=friendly?(z.pantsColor||[.21,.22,.22]):(heavy?[.20,.219,.217]:quick?[.20,.224,.201]:[.244,.251,.234]);
 if(!friendly&&z.tint){const factor=1+z.tint;for(const palette of [skin,cloth,pants]) for(let i=0;i<3;i++) palette[i]=clamp(palette[i]*factor,0,1);}
 const boot=[.132,.136,.126];
 const parts=[];
 function orient(v) {return [(rx*v[0]+fx*v[2])*scale,v[1]*scale,(rz*v[0]+fz*v[2])*scale];}
 function add(p,axes,color,material,tag,shape=0) {
  const center=orient(p);center[0]+=z.x;center[2]+=z.y;
  parts.push({center,axes:axes.map(orient),color,material,tag,shape});
 }
 function orb(x,y,d,w,h,l,color,material,tag,shape) {
  add([x,y,d],[[w,0,0],[0,h,0],[0,0,l]],color,material,tag,shape);
 }
 function bone(a,b,w,d,color,material,tag) {
  const v=b.map((n,i)=>n-a[i]),span=Math.hypot(...v);
  const ey=v.map(n=>n/span),horizontal=Math.hypot(ey[0],ey[1]);
  const ex=horizontal>.01?[ey[1]/horizontal,-ey[0]/horizontal,0]:[1,0,0];
  const ez=[ex[1]*ey[2],-ex[0]*ey[2],ex[0]*ey[1]-ex[1]*ey[0]];
  add(a.map((n,i)=>(n+b[i])*.5),[ex.map(n=>n*w),ey.map(n=>n*(span*.5+w*.24)),ez.map(n=>n*d)],color,material,tag);
 }
 const body='body',head='head', hip=.83+bob, ribs=1.145+bob, shoulders=1.288+bob;
 orb(0,hip,0,.147*width,.129,.093,pants,0,body);
 orb(0,1.025+bob,.025,.142*width,.178,.106,cloth,0,body);
 orb(0,ribs-.035,.047,.185*width,.264,.119,cloth,0,body,2);
 bone([0,1.11+bob,.015],[tilt,1.345+bob,lean],.126*width,.099,cloth,0);
 if(heavy||shield) {
  orb(-.09,1.203+bob,.144,.089,.143,.046,shadowCloth,3);
  orb(.09,1.203+bob,.144,.089,.143,.046,shadowCloth,3);
  for(const x of [-.105,0,.105]) orb(x,1.06+bob,.157,.047,.058,.027,pants,3);
 } else {
  bone([-.105,1.28+bob,.123],[-.065,1.04+bob,.126],.013,.018,shadowCloth,0);
 }
 for(const side of [-1,1]) {
  const strideLeg=side*stride, lift=Math.max(0,Math.cos(phase+(side>0?Math.PI:0)))*.09;
  const pelvis=[side*.087*width,hip-.04,0],knee=[side*.101*width,.47+lift*.22,strideLeg*.093+.045];
  const ankle=[side*.107*width,.11+lift,strideLeg*.175-.028];
  bone(pelvis,knee,.079*width,.080,pants,0,body);
  orb(...knee,.047*width,.050,.048,pants,0);
  bone(knee,ankle,.059*width,.057,pants,0,body);
  orb(ankle[0],ankle[1]-.037,ankle[2]+.032,.066*width,.053,.118,boot,3,body);
  orb(ankle[0],ankle[1]-.067,ankle[2]+.033,.064*width,.022,.111,[.078,.082,.078],3);
  const armSwing=Math.sin(phase+side*1.5)*.058, liftArm=side>0?.032:-.047;
  const s=[side*.177*width,shoulders-(side*.016),lean];
  const elbow=[side*.222*width,1.044+bob+liftArm+reach*.24,.145+armSwing+reach*.53];
  const wrist=[side*.204*width,1.019+bob+liftArm*1.8+reach*.67,.226+armSwing+reach+(side>0?.077:0)];
  orb(...s,.056*width,.064,.057,cloth,0);
  const sleeve=s.map((n,i)=>n+(elbow[i]-n)*(heavy?.69:quick?.83:.53));
  bone(s,sleeve,.067*width,.065,cloth,0,body);
  bone(sleeve,elbow,.053*width,.056,skin,1,body);
  orb(...elbow,.036*width,.038,.040,skin,1);
  bone(elbow,wrist,.046*width,.051,skin,1,body);
  orb(wrist[0],wrist[1]-.007,wrist[2]+.037,.048*width,.027,.052,skin,1,body);
  // 袖管从肩延续到前臂，遮住上臂与肘部的拼装接缝（不参与判定）
  bone(s,[s[0]+(elbow[0]-s[0])*.80,s[1]+(elbow[1]-s[1])*.80,s[2]+(elbow[2]-s[2])*.80],.059*width,.062,cloth,0);
  orb(s[0]+(elbow[0]-s[0])*.80,s[1]+(elbow[1]-s[1])*.80,s[2]+(elbow[2]-s[2])*.80,.045*width,.046,.048,shadowCloth,0);
  for(let digit=-1;digit<=1;digit++) {
   const x=wrist[0]+digit*.021*width;
   bone([x,wrist[1]-.012,wrist[2]+.053],[x+digit*.008,wrist[1]-.030,wrist[2]+.080-Math.abs(digit)*.007],.009,.011,skin,1);
  }
 }
 if(friendly) {
  const gunEnd=qin?.74:lin?.40:.59, gunSize=qin?.038:lin?.026:.030, gunY=qin?1.13:lin?1.08:1.10;
  bone([.205,gunY+bob,.20],[.205,gunY+.02+bob,gunEnd],gunSize,.036,[.105,.11,.118],3);
  orb(.205,gunY-.01+bob,.36,.033,.050,.10,[.14,.10,.06],0);
  if(qin) {
   // 老秦：厚重防寒夹克 + 回收护甲背心，轮廓最宽
   orb(0,1.105+bob,0,.178*width,.185,.118,cloth,0);
   orb(0,1.235+bob,-.004,.192*width,.115,.116,shadowCloth,0);
   orb(0,.975+bob,.01,.166*width,.115,.108,cloth,0);
   orb(-.062,1.135+bob,.168,.072,.145,.008,[.28,.235,.09],3);
   orb(.062,1.135+bob,.168,.072,.145,.008,[.28,.235,.09],3);
   orb(0,1.052+bob,.173,.180,.020,.008,accent,3);
   orb(-.078,1.205+bob,.176,.017,.075,.006,accent,3);
   orb(.078,1.205+bob,.176,.017,.075,.006,accent,3);
   orb(0,1.155+bob,-.176,.135,.11,.010,[.25,.235,.13],3);
  } else if(lin) {
   // 林夏：修身医疗长风衣 + 斜挎药袋，轮廓最窄
   orb(0,1.075+bob,.002,.152*width,.190,.102,[.315,.325,.305],0);
   orb(0,.955+bob,.012,.154*width,.115,.098,[.255,.268,.255],0);
   orb(0,1.17+bob,.174,.056,.056,.010,[.84,.86,.83],3);
   orb(0,1.17+bob,.180,.034,.012,.007,accent,3);
   orb(0,1.17+bob,.180,.012,.034,.007,accent,3);
   orb(-.218,1.21+bob,.060,.028,.019,.028,[.82,.83,.80],3);
   orb(-.070,1.04+bob,.060,.046,.076,.026,[.28,.30,.30],3);
   bone([-.104,1.330+bob,.055],[.108,1.010+bob,.088],.021,.010,[.40,.28,.16],3);
   orb(.112,.990+bob,.086,.046,.058,.028,[.215,.225,.195],3);
   orb(.112,.990+bob,.108,.030,.010,.006,accent,3);
  } else {
   // 小七：兜帽短斗篷 + 层叠围巾，轮廓最碎
   orb(0,1.105+bob,0,.172*width,.165,.112,[.155,.195,.225],0);
   orb(0,1.275+bob,-.008,.196*width,.070,.112,[.125,.165,.195],0);
   orb(0,.945+bob,.010,.158*width,.100,.100,[.140,.170,.190],0);
   orb(0,1.205+bob,.170,.132,.013,.006,[.70,.82,.86],0);
   orb(0,1.075+bob,.170,.132,.011,.006,[.70,.82,.86],0);
   orb(0,1.04+bob,-.170,.135,.20,.055,[.13,.19,.24],3);
   orb(0,1.19+bob,-.196,.10,.052,.022,[.10,.14,.18],3);
   for(const side of [-1,1]) orb(side*.092,1.14+bob,.052,.020,.20,.018,[.12,.16,.21],3);
   orb(0,1.292+bob,.052,.108,.024,.088,accent,0);
   orb(.072,1.238+bob,.072,.028,.070,.020,accent,3);
  }
 } else {
  // 丧尸：将衣领与躯干连成整块，削弱球体拼装感
  orb(0,1.290+bob,lean-.006,.152*width,.050,.098,shadowCloth,0);
  orb(0,1.075+bob,-.004,.152*width,.170,.086,cloth,0);
  orb(0,.952+bob,.004,.150*width,.095,.088,cloth,0);
  orb(-.055*width,1.075+bob,.108,.044,.062,.014,[.21,.035,.03],0,body);
  orb(.072*width,1.01+bob,.104,.032,.042,.012,[.17,.028,.024],0,body);
  orb(.004,1.215+bob,.135,.020,.032,.008,[.24,.045,.034],1);
 }
 if(shield) {
  const plateY=.96+bob,plateZ=.353+reach*.45;
  orb(0,plateY,plateZ,.242,.327,.037,[.19,.248,.28],3,'armor');
  orb(0,plateY,plateZ+.012,.219,.294,.036,[.237,.297,.322],3,'armor',3);
  for(const x of [-.13,.13]) orb(x,plateY+.16,plateZ+.036,.017,.018,.014,[.44,.49,.48],3);
 }
 if(spitter) {
  for(const x of [-.07,.07]) orb(x,1.338+bob,lean+.063,.056,.064,.038,[.37,.48,.188],2);
 }
 if(bomber) {
  orb(0,1.02+bob,lean+.118,.118,.15,.07,[.82,.22,.10],6,'body');
  orb(0,1.02+bob,lean+.185,.045,.06,.02,[1,.55,.18],6);
 }
 const cy=1.525+bob-.024*attack+(screamer&&z.specialWindup>0?.027:0),cz=lean+.019+reach*.33,cx=tilt+(heavy?-.012:.005);
 bone([0,1.290+bob,.068],[cx,cy-.087,cz],.055*width,.069,skin,1,body);
 orb(cx,cy,cz,.104*width,.161,.096,skin,1,head,friendly?0:(screamer?4:1));
 if(shield) orb(cx,cy+.102,cz-.027,.113,.075,.105,[.235,.28,.31],3);
 for(const side of [-1,1]) {
  orb(cx+side*.096*width,cy-.017,cz-.023,.015,.032,.021,skin,1);
 }
 if(friendly) {
  // 收紧五官：小眼白、扁平鼻梁、收敛嘴部，避免假人感
  const eyeX=.030*width,eyeY=cy+.014,eyeD=cz+.090;
  for(const side of [-1,1]) {
   orb(cx+side*eyeX,eyeY,eyeD,.0090,.0072,.0046,[.80,.80,.75],3);
   orb(cx+side*eyeX,eyeY,eyeD+.003,.0046,.0050,.0030,[.06,.055,.05],3);
   orb(cx+side*eyeX,eyeY+.021,eyeD-.011,.023,.0042,.0045,hair,0);
  }
  orb(cx,cy-.008,cz+.091,.011,.022,.009,skin,1);
  if(squad.mask) {
   orb(cx,cy-.058,cz+.076,.056,.030,.013,[.70,.74,.72],3);
   orb(cx,cy-.058,cz+.087,.040,.005,.0035,[.54,.58,.56],3);
   for(const side of [-1,1]) bone([cx+side*.050,cy-.046,cz+.034],[cx+side*.072,cy-.060,cz-.060],.004,.004,[.52,.56,.54],3);
  } else {
   orb(cx,cy-.050,cz+.082,.028,.0062,.0048,[.31,.15,.13],3);
  }
  if(squad.beard) {
   const beard=[.24,.19,.15];
   for(const x of [-.030,-.010,.010,.030]) orb(cx+x*width,cy-.074,cz+.056,.018,.024,.014,beard,3);
  }
  // 自然发帽：一整块包覆头骨，取消箍状的黑带
  orb(cx,cy+.088,cz-.020,.107*width,.078,.090,hair,0);
  orb(cx,cy+.016,cz-.074,.101*width,.116,.064,hair,0);
  orb(cx,cy+.135,cz-.030,.086*width,.030,.070,hair,0);
  for(const side of [-1,1]) orb(cx+side*.088*width,cy+.022,cz-.006,.030,.088,.072,hair,0);
  if(squad.gear==='cap') {
   orb(cx,cy+.104,cz-.008,.110*width,.048,.104,hair,0);
   orb(cx,cy+.056,cz+.082,.094*width,.018,.040,hair,3);
  } else if(squad.gear==='ponytail') {
   orb(cx,cy+.052,cz-.018,.086*width,.048,.084,hair,0);
   bone([cx,cy+.020,cz-.108],[cx,cy-.095,cz-.190],.036,.044,hair,0,body);
   orb(cx,cy-.088,cz-.184,.036,.046,.034,hair,0);
  } else if(squad.gear==='hood') {
   // 兜帽：从后脑连续延伸到肩背
   orb(cx,cy+.050,cz-.052,.124*width,.120,.106,hair,0);
   orb(cx,cy-.030,cz-.086,.130*width,.085,.070,hair,0);
   for(const side of [-1,1]) orb(cx+side*.102*width,cy-.030,cz-.004,.034,.075,.048,hair,0);
   orb(cx,cy-.006,cz+.076,.072,.010,.024,accent,3);
  } else {
   orb(cx,cy+.070,cz+.062,.100*width,.042,.032,hair,0);
   orb(cx,cy+.056,cz+.073,.070*width,.030,.022,hair,0);
  }
  // 高领填住头颈接缝，颜色按角色区分
  const collar=qi?[.16,.20,.23]:lin?[.58,.60,.58]:[.20,.235,.22];
  orb(cx,cy-.118,cz-.006,.094*width,.038,.086,collar,0);
 }
 if(z.dead||z.downed) {
  const fall=z.dead?Math.min(1,(z.deathT??0)/.62):Math.min(1,(z.downT??0)/.62);
  const angle=fall*1.46;
  const dir=(z.dead?z.deathDir:z.downDir)??z.yaw??0;
  const axisX=Math.sin(dir),axisZ=-Math.cos(dir);
  const c=Math.cos(angle),s=Math.sin(angle),one=1-c;
  const pivotX=z.x,pivotZ=z.y;
  for(const part of parts) {
   const cx=part.center[0]-pivotX,cy=part.center[1],cz=part.center[2]-pivotZ;
   const dot=axisX*cx+axisZ*cz,crossX=-axisZ*cy,crossY=axisZ*cx-axisX*cz,crossZ=axisX*cy;
   part.center[0]=cx*c+crossX*s+axisX*dot*one+pivotX;
   part.center[1]=cy*c+crossY*s+.012;
   part.center[2]=cz*c+crossZ*s+axisZ*dot*one+pivotZ;
   part.axes=part.axes.map(axis=>{
    const x=axis[0],y=axis[1],zz=axis[2],dot2=axisX*x+axisZ*zz;
    return [
     x*c+(-axisZ*y)*s+axisX*dot2*one,
     y*c+(axisZ*x-axisX*zz)*s,
     zz*c+axisX*y*s+axisZ*dot2*one
    ];
   });
  }
  if(z.dead) {
   const sink=Math.max(0,Math.min(1,((z.deathT??0)-(z.deathHold??8))/1.1));
   if(sink>0) for(const part of parts) part.center[1]-=sink*.78;
  }
 }
 const elev=floorAt(z.x,z.y);
 if(elev>0) for(const part of parts) part.center[1]+=elev;
 return parts;
}
function hitModel(z,wall,dx,dy,slope) {
 const forward=(z.x-player.x)*dx+(z.y-player.y)*dy;
 const side=(z.y-player.y)*dx-(z.x-player.x)*dy;
 if(forward<-.5||forward>wall+.6||Math.abs(side)>.65) return null;
 const rayVector=[dx,slope,dy], origin=[player.x,eye,player.y];
 let bestDepth=wall,tag=null;
 for(const {center,axes,tag:part} of zombiePose(z,player)) {
  if(!part) continue;
  const o=origin.map((n,i)=>n-center[i]);
  let a=0,b=0,c=-1;
  for(const axis of axes) {
   const length2=axis[0]**2+axis[1]**2+axis[2]**2;
   const ro=(o[0]*axis[0]+o[1]*axis[1]+o[2]*axis[2])/length2;
   const rd=(rayVector[0]*axis[0]+rayVector[1]*axis[1]+rayVector[2]*axis[2])/length2;
   a+=rd*rd;b+=ro*rd;c+=ro*ro;
  }
  const k=b*b-a*c;
  if(k<0) continue;
  const t=(-b-Math.sqrt(k))/a;
  if(t>.035&&t<bestDepth) {bestDepth=t;tag=part;}
 }
 return tag?{depth:bestDepth,critical:tag==='head',armored:tag==='armor'}:null;
}

function paintHud() {
 const item=currentGun(),rounds=currentRounds(),inStory=!!story;
 $('waveLabel').textContent=inStory?'剧情进程':'感染波次';
 if(inStory) {
  const acts=STORY_CHAPTERS[story.chapter].acts;
  $('wave').textContent=String(story.chapter+1).padStart(2,'0');
  $('waveMax').textContent='/'+String(STORY_CHAPTERS.length).padStart(2,'0');
  $('remaining').textContent='检查点 '+Math.min(story.act+1,acts.length)+'/'+acts.length+' · '+zone(player.x,player.y);
 } else {
  $('wave').textContent=String(wave).padStart(2,'0');
  $('waveMax').textContent='/'+(gameMode==='endless'?'∞':'08');
  $('remaining').textContent=waveTime>0?'补给时间 '+Math.ceil(waveTime)+' 秒':'剩余 '+(enemies.length+spawnQueue.length);
 }
 $('health').textContent=player.hp;
 $('life').style.width=player.hp+'%';
 $('life').style.background=player.hp<28?'#ec815c':'';
 $('notice').textContent=noticeTime>0?noticeText:reloadTime>0?'装填中…':'';
 const supply=closestSupply();
 $('interact').textContent=supply<0?'':used[supply]===supplyWave()?'本波已领取':(mobile?'':'[E] ')+'补充弹药和生命';
 $('weapon').textContent=item.name;
 $('zone').textContent=zone(player.x,player.y);
 $('mag').textContent=String(rounds.mag).padStart(2,'0');
 $('reserve').textContent='/ '+rounds.reserve;
 $('nades').textContent='手雷 '+grenadeCount;
 $('kills').textContent='击倒 '+kills+' · ₡'+runCredits;
 const boss=enemies.find(z=>z.boss);
 $('bossHud').hidden=!boss;
 if(boss) {$('bossName').textContent=(boss.bossName||'暴君')+' · TYRANT';$('bossFill').style.width=Math.max(0,boss.hp/boss.maxHp*100)+'%';}
 $('cross').classList.toggle('hit',hitTime>0);
 $('cross').classList.toggle('head',hitTime>0&&headshot);
 $('effects').style.opacity=wounded;
 updateStoryHud();
 paintRadar();
}
function aim(dx,dy) {
 player.angle=(player.angle+dx*.0028*sensitivity)%TAU;
 pitch=clamp(pitch-dy*.0021*sensitivity,-.3,.3);
}
function toggleMute() {
 muted=!muted;save('blackout-muted',muted?'1':'0');
 $('mute').textContent='声音 '+(muted?'关':'开');
 $('mute').setAttribute('aria-pressed',String(!muted));
 if(audioMaster) audioMaster.gain.value=muted?0:masterVolume;
 if(window.DawnAudio) DawnAudio.setMuted(muted);
 if(!muted) {activateAudio();if(mode==='play') startAmbience();syncMusicForMode();}
 else stopAmbience();
}
wideStoryMenu.addEventListener('change',syncStoryDock);
$('start').onclick=start;
$('storyRestart').onclick=()=>{
 if(mode!=='menu'||storyChapter<0||storyChapter>storyProgress) return;
 startStory(storyChapter,{fromStart:true});
};
for(const button of document.querySelectorAll('.mapChoice')) button.onclick=()=>{
 if(mode==='menu') selectMap(button.dataset.map);
};
$('modeStandard').onclick=()=>{if(mode==='menu')setGameMode('standard');};
$('modeEndless').onclick=()=>{if(mode==='menu')setGameMode('endless');};
$('styleSurvival').onclick=()=>{if(mode==='menu')selectPlayStyle('survival');};
$('styleStory').onclick=()=>{if(mode==='menu')selectPlayStyle('story');};
$('openGuide').onclick=()=>$('guide').showModal();
$('closeGuide').onclick=()=>$('guide').close();
$('openArmory').onclick=()=>{shopWeapon=ownedWeapons()[0]?.id||'rifle';renderArmory();$('armory').showModal();};
$('closeArmory').onclick=()=>$('armory').close();
function applySettings() {
 $('sens').value=sensitivity;$('sensVal').textContent=sensitivity.toFixed(2);
 $('fov').value=fovScale;$('fovVal').textContent=fovScale.toFixed(2)+'×';
 $('vol').value=masterVolume;$('volVal').textContent=Math.round(masterVolume*100)+'%';
 $('musicVol').value=musicVolume;$('musicVolVal').textContent=Math.round(musicVolume*100)+'%';
 $('fxToggle').checked=effectsOn;$('fxVal').textContent=effectsOn?'开':'关';
}
$('openSettings').onclick=()=>{applySettings();$('settings').showModal();};
$('closeSettings').onclick=()=>$('settings').close();
$('sens').oninput=event=>{sensitivity=Number(event.target.value)||1;save('blackout-sens',sensitivity);applySettings();};
$('fov').oninput=event=>{fovScale=Number(event.target.value)||1;save('blackout-fov',fovScale);applySettings();resize();};
$('vol').oninput=event=>{
 const value=Number(event.target.value);
 if(Number.isFinite(value)) masterVolume=clamp(value,0,1);
 save('blackout-vol',masterVolume);
 if(audioMaster) audioMaster.gain.value=muted?0:masterVolume;
 applySettings();
};
$('musicVol').oninput=event=>{
 const value=Number(event.target.value);
 if(Number.isFinite(value)) musicVolume=clamp(value,0,1);
 save('blackout-music-vol',musicVolume);
 if(window.DawnAudio) DawnAudio.setMusicVolume(musicVolume);
 applySettings();
};
$('fxToggle').onchange=event=>{effectsOn=event.target.checked;save('blackout-fx',effectsOn?'1':'0');applySettings();};
applySettings();
$('mute').onclick=toggleMute;
$('mute').textContent='声音 '+(muted?'关':'开');
$('mute').setAttribute('aria-pressed',String(!muted));
/* 浏览器要求第一次用户手势后才能播放。点击或按键时创建/恢复 AudioContext，
   主菜单即可开始 menu 音乐；已运行时只同步曲目，不重复起音。 */
function unlockAudioFromGesture() {
 if(muted) return;
 if(!audio||audio.state!=='running') activateAudio();
 syncMusicForMode();
}
window.addEventListener('pointerdown',unlockAudioFromGesture,{passive:true});
window.addEventListener('keydown',unlockAudioFromGesture);
$('home').onclick=()=>{modalActionFn=null;setMode('menu');$('start').focus();};
$('modalAction').onclick=()=>{
 if(mode==='pause') {activateAudio();setMode('play');lockAim();}
 else if(modalActionFn){const action=modalActionFn;modalActionFn=null;action();}
 else start();
};
addEventListener('keydown',event=>{
 const code=event.code;
 if(mode==='map') {
  if((code==='Escape'||code==='KeyM')&&!event.repeat) {event.preventDefault();toggleTactical();}
  return;
 }
 if(code==='KeyM'&&mode==='play') {
  if(!event.repeat) {event.preventDefault();toggleTactical();}
  return;
 }
 if(code==='Escape') {
  if(mode==='play'&&document.pointerLockElement!==W) pause();
  else if(mode==='pause') $('modalAction').click();
  return;
 }
 if(mode!=='play') return;
 if(code==='Space') {
  event.preventDefault();
  if(!event.repeat) jump();
  return;
 }
 if(code.startsWith('Arrow')) event.preventDefault();
 keys.add(code);
 if(event.repeat) return;
 if(code==='KeyR') reload();
 if(code==='KeyG') throwGrenade();
 if(code==='KeyF') melee();
 if(code==='KeyE') resupply();
 for(let i=0;i<5;i++) if(code==='Digit'+(i+1)) switchGun(i);
 if(code==='KeyQ') switchGun((gun+1)%Math.max(1,ownedWeapons().length));
 if(code==='KeyP') pause();
});
addEventListener('keyup',event=>keys.delete(event.code));
addEventListener('blur',()=>{if(mode==='play') pause();});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&mode==='play') pause();});
document.addEventListener('pointerlockchange',()=>{
 const locked=document.pointerLockElement===W;
 if(!locked&&pressed&&mode==='play') pause();
 pressed=locked;
});
document.addEventListener('mousemove',event=>{
 if(mode==='play'&&document.pointerLockElement===W) aim(event.movementX,event.movementY);
});
W.addEventListener('contextmenu',event=>event.preventDefault());
addEventListener('mousedown',event=>{if(mode==='play'&&event.button===2)setAiming(true);});
addEventListener('mouseup',event=>{if(event.button===2)setAiming(false);});
W.addEventListener('pointerdown',event=>{
 if(mode!=='play'||event.button!==0) return;
 if(event.pointerType!=='touch') {lockAim();firing=true;fire();}
 if(document.pointerLockElement!==W) {
  aimPointer={id:event.pointerId,x:event.clientX,y:event.clientY};
  W.setPointerCapture(event.pointerId);
 }
});
W.addEventListener('pointermove',event=>{
 if(mode!=='play'||aimPointer?.id!==event.pointerId||document.pointerLockElement===W) return;
 aim(event.clientX-aimPointer.x,event.clientY-aimPointer.y);
 aimPointer.x=event.clientX;aimPointer.y=event.clientY;
});
for(const name of ['pointerup','pointercancel']) addEventListener(name,event=>{
 if(aimPointer?.id===event.pointerId) aimPointer=null;
 if(event.pointerType!=='touch') firing=false;
});
const stick=$('stick');
function pointStick(event) {
 if(joyId!==event.pointerId) return;
 const box=stick.getBoundingClientRect(), x=event.clientX-box.left-box.width/2, y=event.clientY-box.top-box.height/2;
 const distance=Math.max(33,Math.hypot(x,y));
 joyX=x/distance;joyY=y/distance;
 stick.firstElementChild.style.transform='translate('+joyX*31+'px,'+joyY*31+'px)';
}
stick.addEventListener('pointerdown',event=>{if(joyId!==null) return;joyId=event.pointerId;stick.setPointerCapture(joyId);pointStick(event);});
stick.addEventListener('pointermove',pointStick);
for(const name of ['pointerup','pointercancel','lostpointercapture']) stick.addEventListener(name,event=>{
 if(joyId!==event.pointerId) return;
 joyId=null;joyX=joyY=0;stick.firstElementChild.style.transform='none';
});
$('touchFire').onpointerdown=event=>{event.currentTarget.setPointerCapture(event.pointerId);firing=true;fire();};
for(const name of ['pointerup','pointercancel','lostpointercapture']) $('touchFire').addEventListener(name,()=>{firing=false;});
$('touchSwap').onclick=()=>switchGun((gun+1)%Math.max(1,ownedWeapons().length));
$('touchAim').onpointerdown=event=>{event.currentTarget.setPointerCapture(event.pointerId);setAiming(true);};
for(const name of ['pointerup','pointercancel','lostpointercapture']) $('touchAim').addEventListener(name,()=>setAiming(false));
$('touchReload').onclick=reload;
$('touchSupply').onclick=resupply;
$('touchNade').onclick=throwGrenade;
$('touchMelee').onclick=melee;
$('touchJump').onclick=jump;
$('touchPause').onclick=pause;
$('touchMap').onclick=$('tacticalClose').onclick=toggleTactical;
const requestedMap=new URLSearchParams(location.search).get('map') || location.hash.replace(/^#/,'');
if(MAPS[requestedMap] && requestedMap!=='yard') {survivalMap=requestedMap;applyMap(requestedMap,true);}
if(playStyle==='story') applyMap(STORY_CHAPTERS[storyChapter].map,false);
function loop(now) {
 const dt=Math.min(.048,Math.max(0,(now-last)/1000));last=now;frames++;
 if(mode==='play') update(dt);
 paintYard();
 if(mode==='play') paintHud();
 else $('effects').style.opacity=0;
 requestAnimationFrame(loop);
}
/* 剧情路线自检：在浏览器控制台调用 DawnStoryAudit()，
   返回每章“旧入口 → 各检查点”的 BFS 步长、总步行长度与高度。
   只读临时切换到对应地图，结束后恢复当前地图，不写入存档。 */
window.DawnStoryAudit=function() {
 const previous=selectedMap,report=[];
 for(const chapter of STORY_CHAPTERS) {
  applyMap(chapter.map,false);
  let from={x:worldStart.x,y:worldStart.y},total=0,ok=true;
  const legs=[];
  chapter.acts.forEach((act,index)=>{
   const built=navBuildPath(from.x,from.y,act.point[0],act.point[1]);
   if(!built||built.recovered) ok=false;
   if(built) total+=built.length;
   legs.push({index:index+1,label:act.label,area:act.area,point:act.point,
    kind:act.kind||'checkpoint',hold:act.hold,encounter:act.encounter||null,
    from:[Number(from.x.toFixed(2)),Number(from.y.toFixed(2))],
    startHeight:Number(floorAt(from.x,from.y).toFixed(2)),
    goalHeight:Number(floorAt(act.point[0],act.point[1]).toFixed(2)),
    walkable:!!built&&!built.recovered,
    goalReached:!!built&&!built.recovered&&Math.hypot(built.goal.x-act.point[0],built.goal.y-act.point[1])<.6,
    pathLength:built?Math.round(built.length):null});
   from={x:act.point[0],y:act.point[1]};
  });
  report.push({chapter:chapter.code,title:chapter.title,map:chapter.map,checkpoints:chapter.acts.length,ok,
   walkLength:Math.round(total),legs});
 }
 applyMap(previous,false);
 return report;
};
