'use strict';
/* 破晓守望 · 骨骼角色层。在现有 WebGL1 canvas 上追加 three r152.2 GLB 人形角色。 */
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/three/GLTFLoader.js';
import { clone as cloneSkeleton } from '../vendor/three/SkeletonUtils.js';
import { MeshoptDecoder } from '../vendor/three/meshopt_decoder.js';

const FILES={qin:'./assets/characters/qin.glb',lin:'./assets/characters/lin.glb',qi:'./assets/characters/qi.glb',walker:'./assets/characters/walker.glb',runner:'./assets/characters/runner.glb',brute:'./assets/characters/brute.glb'};
const MAX_DIST=23,MAX_ACTIVE=16,CLONES_PER_FRAME=2,LOADS_PER_FRAME=2,RELEASE_AFTER=9,TAU=Math.PI*2;
const RAW_STYLES={
 qin:{model:'qin',cloth:'#4b4d3a',pants:'#2d2f2a',skin:'#c3a688',hair:'#1c1a17',accent:'#c98d3d'},
 lin:{model:'lin',cloth:'#a8ada8',pants:'#4b5152',skin:'#c9b09a',hair:'#1b1713',accent:'#b34a3b'},
 qi:{model:'qi',cloth:'#3a5b70',pants:'#2d3640',skin:'#c0a58a',hair:'#191a1d',accent:'#a7d4da'},
 /* Infected palettes are deliberately cold, desaturated and uneven. They are
    only the base tint; the shared infected shader adds mottling and worn cloth
    without painting over the eye/brow/lash alpha layers. */
 walker:{model:'walker',cloth:'#5a5c50',pants:'#34362f',skin:'#89978e',hair:'#272420',accent:'#7e734d'},
 runner:{model:'runner',cloth:'#704740',pants:'#393531',skin:'#909d95',hair:'#29241f',accent:'#a3634d'},
 brute:{model:'brute',cloth:'#494c57',pants:'#2e3138',skin:'#919d92',hair:'#211f1c',accent:'#68737f'},
 shield:{model:'brute',cloth:'#3d4a59',pants:'#2d343c',skin:'#9aa69c',hair:'#211f1c',accent:'#7f97a8'},
 spitter:{model:'walker',cloth:'#676240',pants:'#38372b',skin:'#9aa68b',hair:'#292721',accent:'#a8b45f'},
 screamer:{model:'runner',cloth:'#73484a',pants:'#373130',skin:'#9e9993',hair:'#261f1d',accent:'#b15b5d'},
 bomber:{model:'walker',cloth:'#5b4235',pants:'#332d28',skin:'#9e9788',hair:'#28201a',accent:'#b07a3f'},
 boss:{model:'brute',cloth:'#543736',pants:'#2e2a2a',skin:'#98968b',hair:'#1d1917',accent:'#8d5142'}
};
const FRIENDLY_IDS=['qin','lin','qi'];
/* Purely visual x/z silhouette. It never feeds collision, damage or speed, and
   allies always use 1.0 so their authored look is unchanged. */
const INFECTED_WIDTH={walker:.98,runner:.94,brute:1.06,shield:1.04,spitter:.98,screamer:.95,bomber:1.01,boss:1.08};
const POSE_BONE_KEYS={spine:1,spine1:1,spine2:1,neck:1,head:1,leftshoulder:1,rightshoulder:1,leftarm:1,rightarm:1};
const STYLES={};
for(const id in RAW_STYLES){const s=RAW_STYLES[id];STYLES[id]={...s,key:id,colors:{cloth:new THREE.Color(s.cloth),pants:new THREE.Color(s.pants),skin:new THREE.Color(s.skin),hair:new THREE.Color(s.hair),accent:new THREE.Color(s.accent),neutral:new THREE.Color('#96938a')}};}
const CLIP_GROUPS={idle:['idle','stand','breath'],walk:['walk','walking'],shuffle:['slouch walk','walk_slouch','walkslouch'],run:['run','running','sprint','jog'],hit:['hit','hurt','damage','flinch','impact'],death:['death','dead','die','dying','lie_down','liedown','fall','lying'],down:['down','downed','kneel','crouch']};
const state={ready:false,disabled:false,renderer:null,gl:null,canvas:null,scene:null,camera:null,loader:null,models:new Map(),loadQueue:[],active:new Map(),pool:new Map(),claimed:new Set(),candidates:[],frameRecs:[],lastTime:0,lastCleanup:0,theme:null};
let camFill=null,ambient=null,hemi=null,keyLight=null,rimLight=null;
let shadowTexture=null,shadowMaterial=null,shadowGeometry=null;
const proj=new THREE.Matrix4();

function styleFor(actor){
 if(actor.friendly||actor.squad){const id=actor.squad&&actor.squad.id||actor.role;return STYLES[id]||STYLES.walker;}
 return STYLES[actor.type]||STYLES.walker;
}
function normName(name){return String(name||'').toLowerCase().replace(/^.*\|/,'').replace(/[^a-z0-9]/g,'');}
/* GLB material roles. lin/qi/qin/walker/runner carry Hair (MASK), Skin details /
   Eyebrows / Eyelashes (BLEND) and a glossy Eyes material; qin also has a Cap. */
function materialKind(name){
 const n=String(name||'').toLowerCase();
 if(n.indexOf('skin details')>=0||n.indexOf('skin detail')>=0)return 'skinDetail';
 if(/lash/.test(n))return 'lash';
 if(/brow/.test(n))return 'brow';
 if(/eye|iris|pupil|cornea/.test(n))return 'eye';
 if(/teeth|tooth/.test(n))return 'teeth';
 if(/tongue|mouth|lip/.test(n))return 'mouth';
 if(/underbrim/.test(n))return 'trim';
 if(/hair/.test(n))return 'hair';
 if(/cap|hat|helmet|hood/.test(n))return 'cap';
 if(/boot|shoe|foot/.test(n))return 'boot';
 if(/pant|trouser|jean|short|skirt|leg/.test(n))return 'pants';
 if(/shirt|cloth|jacket|coat|top|tunic|uniform|vest|sleeve|sweater|overcoat|scrub|tatter|fatigue|dress|wrap/.test(n))return 'cloth';
 if(/belt|buckle|pouch|strap|harness|gear|armor|pauldron|glove|scarf|patch|badge|cross|button/.test(n))return 'gear';
 if(/skin|body|face|head|hand|arm|neck|flesh/.test(n))return 'skin';
 return 'misc';
}
function pickClip(clips,aliases){
 for(const alias of aliases){const a=normName(alias);for(const c of clips)if(normName(c.name)===a)return c;for(const c of clips)if(normName(c.name).indexOf(a)>=0)return c;}
 return null;
}
function tuneMaterial(m,kind){
 const c=m.clone();
 c.depthTest=true;c.fog=true;c.side=m.side;
 if(c.isMeshStandardMaterial){
  c.metalness=0;c.envMapIntensity=0;c.emissiveIntensity=0;if(c.emissive)c.emissive.setRGB(0,0,0);
  const r=c.roughness==null?1:c.roughness;
  if(kind==='eye')c.roughness=Math.max(.12,Math.min(.30,r));
  else if(kind==='skin')c.roughness=Math.max(.58,Math.min(.90,r));
  else if(kind==='skinDetail')c.roughness=Math.max(.74,Math.min(.95,r));
  else if(kind==='hair')c.roughness=Math.max(.55,Math.min(.80,r));
  else if(kind==='teeth'||kind==='mouth')c.roughness=Math.max(.30,Math.min(.70,r));
  else c.roughness=Math.max(.72,Math.min(1,r));
 }
 if(kind==='hair'){
  /* Keep the authored MASK, but soften the 0.5 cutoff a little: at mip level the
     thin hair cards average below 0.5 and the scalp reads as bald up close. */
  c.transparent=false;c.depthWrite=true;c.depthTest=true;
  c.alphaTest=Math.max(.26,Math.min(.34,c.alphaTest||.5));
 } else if(kind==='skinDetail'||kind==='brow'||kind==='lash'){
  /* Facial detail, brows and lashes are BLEND texel gradients. Alpha-testing
     them turns soft stubble into opaque dark plaques. Keep them blended, never
     write depth, and offset them off the skin shell to avoid z-fighting. */
  c.transparent=true;c.alphaTest=0;c.depthWrite=false;c.depthTest=true;
  c.polygonOffset=true;c.polygonOffsetFactor=-1;c.polygonOffsetUnits=-1;
  c.premultipliedAlpha=false;c.blending=THREE.NormalBlending;c.opacity=Math.min(1,Math.max(.5,m.opacity==null?1:m.opacity));
 } else {
  c.transparent=false;c.depthWrite=true;c.depthTest=true;
  c.alphaTest=c.alphaTest?Math.max(.35,Math.min(.60,c.alphaTest)):0;
 }
 return c;
}
function init(ctx){
 state.ready=true;state.gl=ctx.gl;state.canvas=ctx.canvas;
 try{
  const r=new THREE.WebGLRenderer({canvas:ctx.canvas,context:ctx.gl,alpha:true,antialias:true,premultipliedAlpha:true,powerPreference:'high-performance'});
  r.autoClear=false;r.autoClearColor=false;r.autoClearDepth=false;r.autoClearStencil=false;
  r.setPixelRatio(1);r.shadowMap.enabled=false;r.sortObjects=true;
  if('outputColorSpace' in r)r.outputColorSpace=THREE.SRGBColorSpace;
  r.toneMapping=THREE.ACESFilmicToneMapping;r.toneMappingExposure=.92;
  r.setViewport(0,0,ctx.width,ctx.height);
  state.renderer=r;
 }catch(error){state.disabled=true;console.warn('Character mesh renderer unavailable:',error.message);return;}
 const scene=new THREE.Scene();
 scene.fog=new THREE.Fog(0x0a1112,11,38);
 ambient=new THREE.AmbientLight(0x9aa7a2,.34);scene.add(ambient);
 hemi=new THREE.HemisphereLight(0xa6c3c2,0x2b2820,.56);scene.add(hemi);
 keyLight=new THREE.DirectionalLight(0xffdfb8,.52);keyLight.position.set(-4,8,3);scene.add(keyLight);scene.add(keyLight.target);
 camFill=new THREE.DirectionalLight(0xdfe8ff,.46);scene.add(camFill);scene.add(camFill.target);
 rimLight=new THREE.DirectionalLight(0xa9d3dd,.38);scene.add(rimLight);scene.add(rimLight.target);
 state.scene=scene;
 state.camera=new THREE.PerspectiveCamera(60,1,.05,120);state.camera.rotation.order='YXZ';
 state.loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}
function applyTheme(theme){
 if(!theme||state.theme===theme)return;state.theme=theme;
 const fog=theme.fog||[.10,.18,.19],amb=theme.ambient||[.34,.44,.47],ground=theme.ground||[.25,.27,.27];
 if(state.scene&&state.scene.fog){
  state.scene.fog.color.setRGB(fog[0],fog[1],fog[2]);
  state.scene.fog.near=theme.style==='tunnel'?9:11;
  state.scene.fog.far=theme.style==='yard'?38:34;
 }
 if(ambient)ambient.color.setRGB(Math.min(1,amb[0]*.92+.02),Math.min(1,amb[1]*.92+.02),Math.min(1,amb[2]*.92+.02));
 if(hemi){
  hemi.color.setRGB(Math.min(1,amb[0]*.84+.06),Math.min(1,amb[1]*.88+.05),Math.min(1,amb[2]*.90+.05));
  hemi.groundColor.setRGB(Math.min(1,ground[0]*.92),Math.min(1,ground[1]*.90),Math.min(1,ground[2]*.86));
 }
 if(keyLight){
  const warm=theme.style==='yard'?1:theme.style==='hospital'?.6:.3;
  keyLight.color.setRGB(1,.83+.07*warm,.70+.13*warm);
  keyLight.intensity=.42+.10*warm;
 }
 if(rimLight){
  rimLight.color.setRGB(Math.min(1,amb[2]*1.25+.10),Math.min(1,amb[1]*1.10+.08),Math.min(1,amb[0]*.95+.06));
  rimLight.intensity=theme.style==='tunnel'?.40:.34;
 }
}
function updateCamera(ctx){
 const cam=state.camera;if(!cam)return;
 cam.position.set(ctx.view.x,ctx.eye,ctx.view.y);cam.up.set(0,1,0);
 cam.lookAt(ctx.view.x+ctx.dx,ctx.eye,ctx.view.y+ctx.dy);
 cam.updateMatrixWorld(true);cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
 const sx=ctx.focal*2/ctx.width,sy=ctx.focal*2/ctx.height,uPitch=ctx.look*2;
 proj.set(sx,0,0,0, 0,sy,uPitch,0, 0,0,-1.002,-.122, 0,0,-1,0);
 cam.projectionMatrix.copy(proj);cam.projectionMatrixInverse.copy(proj).invert();
 if(camFill){camFill.position.copy(cam.position);camFill.position.y+=.25;camFill.target.position.set(cam.position.x+ctx.dx*3,cam.position.y-.1,cam.position.z+ctx.dy*3);}
 if(rimLight){
  /* Cold edge light from beyond the actors, aimed back toward the eye: it
     separates dark hair/shoulders from the fogged map without lifting the
     whole body like a fill light. */
  const rx=-ctx.dy,rz=ctx.dx;
  rimLight.position.set(cam.position.x+ctx.dx*5.0+rx*3.0,cam.position.y+2.0,cam.position.z+ctx.dy*5.0+rz*3.0);
  rimLight.target.position.set(cam.position.x-ctx.dx*2.0,cam.position.y+.4,cam.position.z-ctx.dy*2.0);
 }
}
function queueModel(key){
 let m=state.models.get(key);if(m)return;
 m={status:'queued',root:null,clips:[],nativeHeight:1.75,footY:0};state.models.set(key,m);state.loadQueue.push(key);
}
function pumpLoads(){
 let n=0;
 while(state.loadQueue.length&&n<LOADS_PER_FRAME){
  const key=state.loadQueue.shift(),m=state.models.get(key);
  if(!m||m.status!=='queued')continue;
  m.status='loading';n++;
  state.loader.load(FILES[key],gltf=>{
   const root=gltf.scene||gltf.scenes[0];
   root.updateMatrixWorld(true);
   let box;try{box=new THREE.Box3().setFromObject(root);}catch(error){box=null;}
   let h=box&&isFinite(box.max.y-box.min.y)?box.max.y-box.min.y:1.75;
   if(!isFinite(h)||h<.5)h=1.75;
   m.root=root;m.clips=gltf.animations||[];m.nativeHeight=h;m.footY=box&&isFinite(box.min.y)?box.min.y:0;m.status='ready';
  },undefined,error=>{m.status='failed';console.warn('Character GLB unavailable:',key,error&&error.message||error);});
 }
}
function createContactShadowAssets(){
 if(shadowMaterial)return;
 const image=document.createElement('canvas');image.width=image.height=64;
 const p=image.getContext('2d');
 const g=p.createRadialGradient(32,32,2,32,32,31);
 g.addColorStop(0,'rgba(255,255,255,.64)');
 g.addColorStop(.28,'rgba(255,255,255,.44)');
 g.addColorStop(.58,'rgba(255,255,255,.17)');
 g.addColorStop(1,'rgba(255,255,255,0)');
 p.fillStyle=g;p.fillRect(0,0,64,64);
 shadowTexture=new THREE.CanvasTexture(image);
 shadowTexture.minFilter=THREE.LinearFilter;
 shadowTexture.magFilter=THREE.LinearFilter;
 shadowTexture.generateMipmaps=false;
 shadowGeometry=new THREE.CircleGeometry(1,22);
 shadowMaterial=new THREE.MeshBasicMaterial({map:shadowTexture,color:0x060b0c,transparent:true,opacity:.52,depthWrite:false,depthTest:true,side:THREE.DoubleSide,fog:true,toneMapped:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
}
function createContactShadow(){
 createContactShadowAssets();
 const mesh=new THREE.Mesh(shadowGeometry,shadowMaterial);
 mesh.rotation.x=-Math.PI/2;
 mesh.position.y=.002;
 mesh.renderOrder=1;
 mesh.frustumCulled=false;
 mesh.scale.set(.36,.46,1);
 return mesh;
}
function createRecord(key,def){
 const root=new THREE.Group(),fall=new THREE.Group(),scaled=new THREE.Group(),breath=new THREE.Group(),model=cloneSkeleton(def.root);
 /* Small chest-height pivot for procedural breathing/idle weight shift. The
    baked clips remain untouched; this group only adds a few millimetres. */
 breath.position.y=1.08;
 model.position.set(0,-def.footY-1.08,0);breath.add(model);scaled.add(breath);fall.add(scaled);root.add(fall);state.scene.add(root);root.visible=false;
 const shadow=createContactShadow();root.add(shadow);
 const materials=[];
 model.traverse(o=>{
  if(!o.isMesh&&!o.isSkinnedMesh)return;
  o.frustumCulled=false;o.castShadow=false;o.receiveShadow=false;
  const src=o.material;
  const conv=m=>{
   const kind=materialKind(m.name);
   const c=tuneMaterial(m,kind);
   /* Blend layers must draw after the opaque skin/hair: details first, then
      brows, then lashes. */
   o.renderOrder=kind==='skinDetail'?2:kind==='brow'?3:kind==='lash'?4:0;
   materials.push({mat:c,base:c.color?c.color.clone():new THREE.Color(1,1,1),rough:c.roughness,name:(m.name||'').toLowerCase(),kind});
   return c;
  };
  o.material=Array.isArray(src)?src.map(conv):conv(src);
 });
 /* Cache a small set of animated torso/head/shoulder bones with their bind
    rotations. Infected-only offsets are applied after AnimationMixer.update()
    and the bind rotation is restored before the next mixer update, so offsets
    never accumulate across frames and never touch the hips/legs/ground. */
 const poseBones={};
 model.traverse(o=>{
  if(!o.isBone)return;
  const boneKey=normName(o.name);
  if(POSE_BONE_KEYS[boneKey])poseBones[boneKey]={bone:o,base:o.quaternion.clone()};
 });
 const rec={root,fall,scaled,breath,shadow,model,mixer:new THREE.AnimationMixer(model),actions:{},materials,poseBones,poseApplied:false,infected:false,variant:null,modelKey:key,actor:null,style:null,styleSig:null,mode:null,loco:'idle',action:null,speed:0,yaw:0,lastX:0,lastY:0,hitUntil:0,hitReady:0,bobPhase:0,breathPhase:Math.random()*TAU,animSeed:Math.random(),phase:Math.random()*TAU,lastSeen:0};
 for(const kind in CLIP_GROUPS){const clip=pickClip(def.clips,CLIP_GROUPS[kind]);if(clip)rec.actions[kind]=rec.mixer.clipAction(clip);}
 return rec;
}
/* Infected colour treatment. The shader only edits diffuseColor after the
   authored map has been sampled, so stubble, lashes, brows and hair alpha keep
   their soft gradients instead of turning into opaque black cards. */
const INFECTED_SHADER={
 skin:[
  'float dwLum=dot(diffuseColor.rgb,vec3(.299,.587,.114));',
  'vec3 dwCool=vec3(dwLum*.72,dwLum*.92,dwLum*.85);',
  'vec3 dwPale=vec3(dwLum*1.03,dwLum*1.10,dwLum*1.05);',
  'vec3 dwSkin=mix(dwCool,dwPale,.30+.24*uDwTone);',
  'diffuseColor.rgb=mix(diffuseColor.rgb,dwSkin,.58);',
  '#ifdef USE_UV',
  'float dwA=sin(vUv.x*11.0+uDwSeed)*sin(vUv.y*17.0-uDwSeed*.7);',
  'float dwB=sin((vUv.x+vUv.y)*29.0+uDwSeed*1.9);',
  'float dwPatch=.5+.5*(dwA*.68+dwB*.32);',
  'diffuseColor.rgb*=.90+.16*dwPatch;',
  'diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.78,.91,.86),.22*(1.0-dwPatch));',
  '#endif'
 ].join('\n'),
 cloth:[
  'float dwLum=dot(diffuseColor.rgb,vec3(.299,.587,.114));',
  'vec3 dwAged=vec3(dwLum*(.70+.05*uDwTone),dwLum*(.75+.04*uDwTone),dwLum*(.63+.05*uDwTone));',
  'diffuseColor.rgb=mix(diffuseColor.rgb,dwAged,.48);',
  '#ifdef USE_UV',
  'float dwA=sin(vUv.x*9.0+uDwSeed*.8)*sin(vUv.y*15.0-uDwSeed);',
  'float dwB=sin(vUv.x*31.0+vUv.y*23.0+uDwSeed*2.1);',
  'float dwWear=.5+.5*(dwA*.72+dwB*.28);',
  'float dwWornEdge=smoothstep(.63,.90,dwWear);',
  'diffuseColor.rgb*=.86+.19*dwWear;',
  'diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dwLum*.50,dwLum*.47,dwLum*.39),dwWornEdge*.18);',
  '#endif'
 ].join('\n'),
 hair:[
  'float dwLum=dot(diffuseColor.rgb,vec3(.299,.587,.114));',
  'diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dwLum*.90,dwLum*.89,dwLum*.86),.16+.08*uDwTone);'
 ].join('\n'),
 eye:[
  'float dwLum=dot(diffuseColor.rgb,vec3(.299,.587,.114));',
  'vec3 dwFog=vec3(.56,.62,.60)+vec3(.07,.06,.05)*uDwTone;',
  'diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(dwLum),dwFog,.52),.55);'
 ].join('\n')
};
function infectedMaterial(material,kind,variant){
 const shade=INFECTED_SHADER[kind];
 if(!shade||!material.isMeshStandardMaterial)return;
 const data=material.userData;
 let uniforms=data.dawnInfectedUniforms;
 if(!uniforms||data.dawnGrime!==kind){
  uniforms={uDwSeed:{value:variant.seed},uDwTone:{value:variant.tone}};
  data.dawnInfectedUniforms=uniforms;
  data.dawnGrime=kind;
  material.onBeforeCompile=shader=>{
   shader.uniforms.uDwSeed=uniforms.uDwSeed;
   shader.uniforms.uDwTone=uniforms.uDwTone;
   shader.fragmentShader='uniform float uDwSeed;\nuniform float uDwTone;\n'+shader.fragmentShader.replace('#include <color_fragment>',['#include <color_fragment>',shade].join('\n'));
  };
  material.customProgramCacheKey=()=>('dawnwatch-infected-'+kind);
  material.needsUpdate=true;
 } else {
  uniforms.uDwSeed.value=variant.seed;
  uniforms.uDwTone.value=variant.tone;
 }
}
function cleanMaterial(item){
 const material=item.mat;
 if(!material.userData.dawnInfectedUniforms)return;
 material.userData.dawnInfectedUniforms=null;
 material.userData.dawnGrime=null;
 material.onBeforeCompile=()=>{};
 material.customProgramCacheKey=()=>('dawnwatch-clean');
 material.needsUpdate=true;
}
function infectedVariant(actor,style){
 const tint=actor&&Number.isFinite(actor.tint)?actor.tint:0;
 const tag=String(actor&&actor.type||style&&style.key||'walker');
 let hash=0;for(let i=0;i<tag.length;i++)hash=(hash*31+tag.charCodeAt(i))>>>0;
 const seed=((hash%1000)*.37+tint*149)%TAU;
 const tone=Math.max(0,Math.min(1,(Math.sin(seed*1.31+hash*.0021)+1)*.5));
 return {seed:(seed+TAU)%TAU,tone,shift:Math.max(-1,Math.min(1,tint/.07||0))};
}
function applyStyle(rec,style){
 if(!style||rec.styleSig===style.key)return;rec.styleSig=style.key;
 const infected=!FRIENDLY_IDS.includes(style.key);
 const variant=infected?infectedVariant(rec.actor,style):null;
 rec.infected=infected;rec.variant=variant;
 const bootTint=new THREE.Color('#2b2d2a');
 const fogEye=new THREE.Color('#b7c4be');
 for(const item of rec.materials){
  const kind=item.kind,n=item.name;
  /* The clouded eye is a separate opaque material. Desaturate it and dull the
     gloss for infected actors; friends keep the authored eye exactly as-is. */
  if(kind==='eye'){
   item.mat.color.copy(item.base);
   if(infected){
    item.mat.color.lerp(fogEye,.28);
    item.mat.roughness=Math.max(Number.isFinite(item.rough)?item.rough:.20,.52);
    item.mat.metalness=0;
    infectedMaterial(item.mat,'eye',variant);
   } else {
    item.mat.roughness=Number.isFinite(item.rough)?item.rough:item.mat.roughness;
    cleanMaterial(item);
   }
   continue;
  }
  /* Teeth, tongue, cap underbrim and the BLEND skin-detail map keep their
     authored colours. Tinting them is what blackened the stubble/mouth. */
  if(kind==='teeth'||kind==='mouth'||kind==='skinDetail'||kind==='trim'){
   item.mat.color.copy(item.base);cleanMaterial(item);continue;
  }
  let target=style.colors.neutral,strength=.12;
  if(kind==='hair'){target=style.colors.hair;strength=item.mat.map?.30:.50;}
  else if(kind==='brow'||kind==='lash'){target=style.colors.hair;strength=.62;}
  else if(kind==='pants'){target=style.colors.pants;strength=item.mat.map?(infected?.52:.5):.78;}
  else if(kind==='cloth'){target=style.colors.cloth;strength=item.mat.map?(infected?.52:.5):.8;}
  else if(kind==='cap'){target=style.colors.cloth;strength=.45;}
  else if(kind==='boot'){target=bootTint;strength=item.mat.map?.45:.62;}
  else if(kind==='gear'){
   if(/leather armor|pauldron|glove/.test(n)){target=style.colors.pants;strength=.32;}
   else if(/cross|button/.test(n)){target=style.colors.accent;strength=.58;}
   else {target=style.colors.accent;strength=.38;}
  }
  else if(kind==='skin'){target=style.colors.skin;strength=item.mat.map?(infected?.34:.10):.5;}
  else {target=item.mat.map?style.colors.neutral:style.colors.cloth;strength=item.mat.map?.1:.4;}
  item.mat.color.copy(item.base).lerp(target,strength);
  if(infected&&variant&&item.mat.color){
   /* Small per-spawn shift keeps repeated walkers/runners from reading as
    * clones while staying inside a cold, dirty palette. */
   item.mat.color.offsetHSL(variant.shift*.006,variant.shift*.025,(variant.tone-.5)*.045);
  }
  if(infected&&variant){
   let shaderKind=null;
   if(kind==='skin')shaderKind='skin';
   else if(kind==='hair')shaderKind='hair';
   else if(kind==='cloth'||kind==='pants'||kind==='boot'||kind==='cap')shaderKind='cloth';
   if(shaderKind)infectedMaterial(item.mat,shaderKind,variant);
   else cleanMaterial(item);
  } else cleanMaterial(item);
 }
}
function applyHeight(rec,actor,ctx,def){
 const kind=actor.squad&&actor.squad.height||actor.kind&&actor.kind.height||ctx.types&&actor.type&&ctx.types[actor.type]&&ctx.types[actor.type].height||1.75;
 const s=Math.max(.45,Math.min(2.4,kind/(def.nativeHeight||1.75)));
 const infected=!actor.friendly&&!actor.squad;
 const width=infected?(INFECTED_WIDTH[actor.type]||1):1;
 rec.visualWidth=width;
 rec.scaled.scale.set(s*width,s,s*width);
}
function acquire(actor,style,dist,def,ctx){
 let rec=null;const pool=state.pool.get(style.model);
 if(pool&&pool.length)rec=pool.pop();
 if(!rec)rec=createRecord(style.model,def);
 rec.actor=actor;rec.modelKey=style.model;rec.style=style;rec.styleSig=null;
 rec.root.visible=true;rec.speed=0;rec.mode=null;rec.loco='idle';rec.action=null;rec.hitUntil=0;rec.hitReady=0;rec.bobPhase=0;
 rec.infected=false;rec.variant=null;rec.poseApplied=false;
 rec.breathPhase=Math.random()*TAU;rec.phase=Math.random()*TAU;
 rec.fall.rotation.set(0,0,0);rec.fall.position.set(0,0,0);rec.breath.rotation.set(0,0,0);
 rec.shadow.scale.set(.36,.46,1);rec.mixer.stopAllAction();resetPoseBones(rec);
 rec.lastX=actor.x;rec.lastY=actor.y;rec.lastSeen=performance.now()/1000;
 rec.yaw=Number.isFinite(actor.yaw)?actor.yaw:Math.atan2(ctx.view.y-actor.y,ctx.view.x-actor.x);
 applyStyle(rec,style);applyHeight(rec,actor,ctx,def);
 state.active.set(actor,rec);return rec;
}
function release(rec){
 if(!rec.actor)return;state.active.delete(rec.actor);rec.actor=null;rec.root.visible=false;
 resetPoseBones(rec);rec.poseApplied=false;
 const pool=state.pool.get(rec.modelKey)||[];
 if(pool.length<10){pool.push(rec);state.pool.set(rec.modelKey,pool);}
 else {state.scene.remove(rec.root);for(const item of rec.materials)item.mat.dispose();}
}
function playAction(rec,action,once,fade){
 if(!action){if(rec.action){rec.action.fadeOut(fade||.2);rec.action=null;}return;}
 if(rec.action===action&&!once)return;
 const prev=rec.action;
 action.reset();action.enabled=true;action.setEffectiveWeight(1);action.setEffectiveTimeScale(1);
 action.setLoop(once?THREE.LoopOnce:THREE.LoopRepeat,once?1:Infinity);action.clampWhenFinished=!!once;
 action.play();
 if(prev&&prev!==action){
  if(prev.isRunning())action.crossFadeFrom(prev,fade||.2,true);
  else {prev.fadeOut(fade||.2);action.fadeIn(fade||.2);}
 } else if(!prev)action.fadeIn(fade||.15);
 rec.action=action;
}
const poseEuler=new THREE.Euler(),poseQuat=new THREE.Quaternion();
function resetPoseBones(rec){
 if(!rec||!rec.poseBones)return;
 const bones=rec.poseBones;
 for(const key in bones)bones[key].bone.quaternion.copy(bones[key].base);
}
function poseBone(bones,key,x,y,z){
 const entry=bones&&bones[key];
 if(!entry)return;
 poseEuler.set(x,y,z,'XYZ');
 poseQuat.setFromEuler(poseEuler);
 entry.bone.quaternion.multiply(poseQuat);
}
/* Infected-only additive posture, applied after the mixer has evaluated the
   inherited clip. A resets to the bind rotation happens every frame before the
   next mixer update, so these offsets cannot accumulate. Hips and leg bones are
   intentionally excluded: feet stay on the clip's ground contact. */
function applyInfectedPose(rec,mode,loco){
 const bones=rec.poseBones;if(!bones)return;
 const a=rec.actor||{},type=a.type||(rec.style&&rec.style.model)||'walker';
 const brute=type==='brute'||type==='boss';
 const fast=type==='runner'||type==='screamer';
 const build=brute?1.15:fast?.92:1;
 const phase=rec.phase||0,breathe=rec.breathPhase||0;
 const drift=Math.sin(breathe*.37+phase)*.65+Math.sin(breathe*.19+phase*1.73)*.35;
 const tremble=Math.sin(breathe*2.9+phase*2.1)*.0045;
 const move=loco==='run'?.42:loco==='walk'?.70:1;
 const w=(mode==='hit'?.55:1)*move*build;
 const lean=(.050+.012*drift)*w;
 const side=(brute?.050:fast?-.032:.018)*w;
 const headRoll=(brute?.075:fast?.105:.090)*w;
 const headTurn=(fast?-.095:brute?.055:.075)*w+drift*.030*w;
 const tick=Math.sin(breathe*.23+phase*2.7);
 const twitch=tick>.93?(tick-.93)*.12:0;
 poseBone(bones,'spine',lean,drift*.010*w,side*.55);
 poseBone(bones,'spine1',lean*.58,-drift*.008*w,side*.42);
 poseBone(bones,'spine2',lean*.30,0,side*.26);
 poseBone(bones,'neck',lean*.22+tremble,-headTurn*.32,-headRoll*.18);
 poseBone(bones,'head',lean*.10+tremble*.6+twitch,headTurn,headRoll+twitch*.8);
 poseBone(bones,'leftshoulder',0,0,.038*w+drift*.010*w);
 poseBone(bones,'rightshoulder',0,0,-.062*w-drift*.012*w);
 if(loco==='walk'||loco==='run'){
  const swing=Math.sin(rec.bobPhase*.5+phase);
  poseBone(bones,'leftarm',swing*.020*w,0,.030*w);
  poseBone(bones,'rightarm',-swing*.016*w,0,-.040*w);
 } else {
  poseBone(bones,'leftarm',0,0,.026*w);
  poseBone(bones,'rightarm',0,0,-.034*w);
 }
}
function updateActor(rec,ctx,dt,now){
 const a=rec.actor;if(!a)return;
 rec.lastSeen=now;
 const floor=typeof ctx.floorAt==='function'?ctx.floorAt(a.x,a.y):0;
 rec.root.position.set(a.x,(Number.isFinite(floor)?floor:0)+.012,a.y);
 let inst=Math.hypot(a.x-rec.lastX,a.y-rec.lastY)/Math.max(dt,.0001);
 if(!Number.isFinite(inst)||inst>8)inst=0;
 const accelerating=inst>rec.speed;
 rec.speed+=(Math.min(7,inst)-rec.speed)*Math.min(1,dt*(accelerating?10:14));
 rec.lastX=a.x;rec.lastY=a.y;
 const dead=!!a.dead,down=!!a.downed;
 if(dead||down)rec.speed=0;
 /* Displacement-driven gait with hysteresis: idle<->walk and walk<->run keep
    distinct enter/exit thresholds so a stop does not chatter or spin on the spot. */
 let loco=rec.loco||'idle';
 const runOn=a.type==='runner'?1.0:2.15,runOff=a.type==='runner'?.85:1.62;
 if(loco==='run'){if(rec.speed<runOff)loco='walk';}
 else if(loco==='walk'){if(rec.speed>runOn)loco='run';else if(rec.speed<.11)loco='idle';}
 else {if(rec.speed>runOn)loco='run';else if(rec.speed>.20)loco='walk';}
 if(dead||down)loco='idle';
 rec.loco=loco;
 let yaw;
 if(Number.isFinite(a.yaw))yaw=a.yaw;
 else if(rec.speed>.14||dead||down||rec.mode==='hit')yaw=Math.atan2(ctx.view.y-a.y,ctx.view.x-a.x);
 else yaw=rec.yaw;
 if(dead&&Number.isFinite(a.deathDir))yaw=a.deathDir;
 else if(down&&Number.isFinite(a.downDir))yaw=a.downDir;
 const diff=((yaw-rec.yaw+Math.PI)%TAU+TAU)%TAU-Math.PI;
 const turnRate=dead||down?13:(rec.speed>.18?8:4.2);
 if(Math.abs(diff)>.0035)rec.yaw+=diff*Math.min(1,dt*turnRate);
 rec.root.rotation.y=Math.PI/2-rec.yaw;
 if(!dead&&!down&&a.flash>0&&now>=rec.hitReady){rec.hitReady=now+.55;const hit=rec.actions.hit;rec.hitUntil=now+(hit?Math.max(.22,hit.getClip().duration*.85):.2);}
 const hit=!dead&&!down&&now<rec.hitUntil;
 const mode=dead?'death':down?'down':hit?'hit':loco;
 let action=null;
 if(mode==='death')action=rec.actions.death||null;
 else if(mode==='down')action=rec.actions.down||rec.actions.death||null;
 else if(mode==='hit')action=rec.actions.hit||rec.actions.walk||rec.actions.idle||null;
 else if(mode==='run')action=rec.actions.run||rec.actions.walk||rec.actions.idle||null;
 else if(mode==='walk')action=(!a.friendly&&a.type!=='runner'?rec.actions.shuffle:null)||rec.actions.walk||rec.actions.run||rec.actions.idle||null;
 else action=rec.actions.idle||null;
 const once=mode==='death'||mode==='down';
 if(mode!==rec.mode||(once&&rec.action!==action)){
  let fade=.22;
  if(mode==='death'||mode==='down')fade=.30;
  else if(mode==='hit')fade=.12;
  else if(rec.mode==='hit')fade=.28;
  else if((rec.mode==='idle')!==(mode==='idle'))fade=.30;
  else fade=.18;
  playAction(rec,action,once,fade);rec.mode=mode;
 }
 if(action){
  if(mode==='walk'||mode==='run'){
   const ref=mode==='run'?3.15:(!a.friendly&&a.type!=='runner'?1.02:1.32);
   let scale=Math.max(.55,Math.min(1.65,rec.speed/ref));
   /* A few percent of slow hitch on top of the displacement-matched stride;
      the clip is still chosen by actual movement speed. */
   if(rec.infected){
    const hitch=Math.sin(rec.bobPhase*.19+rec.phase*1.7)*.5+Math.sin(rec.bobPhase*.071+rec.phase*3.1)*.5;
    scale*=1+hitch*.055;
   }
   action.setEffectiveTimeScale(scale);
  } else if(mode==='idle')action.setEffectiveTimeScale(.90+rec.animSeed*.12);
 }
 const hunch=!a.friendly&&!dead&&!down?(a.type==='runner'?.10:a.type==='brute'?.07:.12):0;
 let fallTarget=hunch;
 if(!dead&&!down)fallTarget+=loco==='run'?.06:loco==='walk'?.02:0;
 if(mode==='death'&&!rec.actions.death){const t=Math.max(0,Math.min(1,(a.deathT||0)/.62));fallTarget=-1.45*t*t*(3-2*t);}
 else if(mode==='down'&&!rec.actions.down&&!rec.actions.death){const t=Math.max(0,Math.min(1,(a.downT||0)/.62));fallTarget=-1.35*t*t*(3-2*t);}
 if(mode==='hit')fallTarget-=Math.min(.12,Math.max(0,a.flash||0)*.8);
 rec.fall.rotation.x+=(fallTarget-rec.fall.rotation.x)*Math.min(1,dt*9);
 /* Gait phase follows real displacement; idle uses a slow breath instead. */
 rec.breathPhase+=dt*(1.02+rec.animSeed*.30);
 const pace=dead||down?0:Math.min(11.5,1.6+rec.speed*2.4)+(dead||down?0:2.2);
 rec.bobPhase+=dt*pace;
 const swayAmp=dead||down?0:mode==='run'?.030:mode==='walk'?.016:(rec.infected?.0055:.0035);
 const swayTarget=Math.sin(rec.bobPhase*.5+rec.phase)*swayAmp;
 rec.fall.rotation.z+=(swayTarget-rec.fall.rotation.z)*Math.min(1,dt*7);
 const amp=dead||down?0:mode==='run'?.026:mode==='walk'?.016:.004;
 const lift=dead||down?0:((mode==='walk'||mode==='run')?Math.abs(Math.sin(rec.bobPhase))*amp:(Math.sin(rec.breathPhase)*.5+.5)*.0045);
 rec.fall.position.y+=(lift-rec.fall.position.y)*Math.min(1,dt*12);
 if(rec.breath){
  const breathe=dead||down?0:mode==='idle'?1:mode==='walk'?.36:.22;
  rec.breath.rotation.x=(Math.sin(rec.breathPhase)*.0072+Math.sin(rec.breathPhase*2.13+1.4)*.0023)*breathe;
  rec.breath.rotation.z=Math.sin(rec.breathPhase*.57+rec.phase)*.0042*breathe;
  rec.breath.rotation.y=0;
 }
 if(rec.shadow){
  const s=Math.abs(rec.scaled.scale.x)||1;
  const heavy=!a.friendly&&(a.type==='brute'||a.type==='boss');
  const grow=dead?1.6:down?1.25:1;
  rec.shadow.scale.set((heavy?.50:.36)*s*grow,(heavy?.58:.46)*s*grow,1);
 }
 if(rec.infected&&rec.poseBones){
  if(dead||down){
   if(rec.poseApplied){resetPoseBones(rec);rec.poseApplied=false;}
  } else resetPoseBones(rec);
 }
 rec.mixer.update(dt);
 if(rec.infected&&rec.poseBones&&!dead&&!down){
  applyInfectedPose(rec,mode,loco);
  rec.poseApplied=true;
 }
}
function claim(ctx){
 if(state.disabled)return null;
 if(!state.ready)init(ctx);
 if(state.disabled||!state.renderer)return null;
 const gl=state.gl;if(gl.isContextLost&&gl.isContextLost())return null;
 const now=performance.now()/1000;let dt=now-state.lastTime;state.lastTime=now;
 if(!(dt>0)||dt>.15)dt=1/60;
 updateCamera(ctx);applyTheme(ctx.theme);pumpLoads();
 const claimed=state.claimed;claimed.clear();const candidates=state.candidates;candidates.length=0;
 for(const item of ctx.items){
  const actor=item&&item.actor;if(!actor)continue;
  const style=styleFor(actor);if(!style||!FILES[style.model])continue;
  if(!Number.isFinite(actor.x)||!Number.isFinite(actor.y))continue;
  const dx=actor.x-ctx.view.x,dz=actor.y-ctx.view.y,dist=Math.hypot(dx,dz);
  if(dist>MAX_DIST)continue;
  const def=state.models.get(style.model);
  if(!def){queueModel(style.model);continue;}
  if(def.status==='failed')continue;
  if(def.status!=='ready')continue;
  let rec=state.active.get(actor);
  if(rec&&rec.modelKey!==style.model){release(rec);rec=null;}
  if(rec){claimed.add(actor);rec.style=style;rec.lastSeen=now;continue;}
  candidates.push({actor,style,dist});
 }
 candidates.sort((a,b)=>a.dist-b.dist);
 let clones=0;
 for(const c of candidates){
  if(clones>=CLONES_PER_FRAME||state.active.size>=MAX_ACTIVE)break;
  const def=state.models.get(c.style.model);
  if(!def||def.status!=='ready')continue;
  if(acquire(c.actor,c.style,c.dist,def,ctx)){claimed.add(c.actor);clones++;}
 }
 if(now-state.lastCleanup>2){state.lastCleanup=now;for(const rec of Array.from(state.active.values()))if(now-rec.lastSeen>RELEASE_AFTER)release(rec);}
 const recs=state.frameRecs;recs.length=0;
 for(const entry of state.active){const actor=entry[0],rec=entry[1];if(claimed.has(actor)){rec.root.visible=true;recs.push(rec);}else rec.root.visible=false;}
 for(const rec of recs)updateActor(rec,ctx,dt,now);
 if(state.renderer)state.renderer.setViewport(0,0,ctx.width,ctx.height);
 return claimed;
}
function render(){
 if(state.disabled||!state.renderer||!state.claimed.size)return;
 const r=state.renderer,gl=state.gl;
 try{
  if(r.resetState)r.resetState();
  r.setViewport(0,0,gl.drawingBufferWidth||state.canvas.width,gl.drawingBufferHeight||state.canvas.height);
  r.autoClear=false;r.autoClearColor=false;r.autoClearDepth=false;r.autoClearStencil=false;
  r.render(state.scene,state.camera);
 }catch(error){state.disabled=true;console.warn('Character mesh draw disabled:',error.message);}
 gl.viewport(0,0,gl.drawingBufferWidth||state.canvas.width,gl.drawingBufferHeight||state.canvas.height);
 gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);
 gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.depthMask(true);gl.colorMask(true,true,true,true);
 gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,null);
 gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);
}
window.DawnwatchCharacters={claim,render,status:()=>({disabled:state.disabled,models:Array.from(state.models,([key,data])=>[key,data.status]),active:state.active.size,claimed:state.claimed.size,lost:!!state.gl?.isContextLost()}),debug:()=>Array.from(state.active.values()).filter(r=>r.actor).map(r=>({id:r.actor.squad&&r.actor.squad.id||r.actor.type,model:r.modelKey,mode:r.mode,loco:r.loco,speed:+r.speed.toFixed(2),infected:r.infected,visualWidth:r.visualWidth||1,variant:r.variant?{seed:+r.variant.seed.toFixed(2),tone:+r.variant.tone.toFixed(2),shift:+r.variant.shift.toFixed(2)}:null,poseBones:Object.keys(r.poseBones||{}).length,poseApplied:!!r.poseApplied,clips:Object.keys(r.actions),materials:r.materials.map(m=>m.name+'='+m.kind)}))};
