function reject(message){throw Object.assign(new Error(message),{code:"invalid-scene-contract"});}

function record(value,keys,label){
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k))) reject(`Invalid ${label} fields.`);
}

function slug(value){return typeof value==="string"&&/^[a-z][a-z0-9-]{0,47}$/.test(value)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value);}

function integer(value,min,max){return Number.isSafeInteger(value)&&value>=min&&value<=max;}

function vec(value){return Array.isArray(value)&&value.length===3&&value.every(n=>typeof n==="number"&&Number.isFinite(n)&&Math.abs(n)<=1e6);}

function cameraFrame(value,frames,previous){
  record(value,["frame","position","target","up","verticalFovDegrees"],"camera frame");
  if(!integer(value.frame,0,frames-1)||value.frame<=previous) reject("Camera frames must be strictly ordered and within the shot.");
  if(![value.position,value.target,value.up].every(vec)) reject("Camera requires finite three-dimensional position, target and up vectors.");
  const d=value.target.map((n,i)=>n-value.position[i]), up=value.up;
  const dn=Math.hypot(...d),un=Math.hypot(...up);
  if(dn<1e-6||un<1e-6) reject("Camera direction and up must be nonzero.");
  const dot=d.reduce((sum,n,i)=>sum+n*up[i],0)/(dn*un);
  if(Math.abs(dot)>0.999999) reject("Camera direction and up must not be parallel.");
  if(typeof value.verticalFovDegrees!=="number"||!Number.isFinite(value.verticalFovDegrees)||value.verticalFovDegrees<=0||value.verticalFovDegrees>=180) reject("Invalid vertical FOV.");
}

function asset(value,ids,frames){
  record(value,["id","sourceEngine","sha256","animation"],"asset");
  if(!slug(value.id)||ids.has(value.id)) reject("Asset IDs must be unique safe slugs.");
  ids.add(value.id);
  if(!["threejs","blender","godot"].includes(value.sourceEngine)) reject("Unknown source engine.");
  if(typeof value.sha256!=="string"||!/^[a-f0-9]{64}$/.test(value.sha256)) reject("Asset requires a declared SHA-256 digest.");
  if(value.animation!==undefined){
    record(value.animation,["clip","startFrame","endFrameExclusive","sourceOffsetSeconds"],"animation");
    const a=value.animation;
    if(typeof a.clip!=="string"||!a.clip.trim()||a.clip.length>128||/[\u0000-\u001f\u007f]/.test(a.clip)) reject("Invalid animation clip name.");
    if(!integer(a.startFrame,0,frames-1)||!integer(a.endFrameExclusive,a.startFrame+1,frames)) reject("Invalid animation frame interval.");
    if(typeof a.sourceOffsetSeconds!=="number"||!Number.isFinite(a.sourceOffsetSeconds)||a.sourceOffsetSeconds<0||a.sourceOffsetSeconds>86400) reject("Invalid animation source offset.");
  }
  return {...value,path:`explainer/assets/${value.id}.glb`};
}

function convertBlender(vector){return [vector[0],-vector[2]||0,vector[1]];}

export function sceneContract(input){
  if(typeof input!=="string"||input.length>262144) reject("Expected a bounded JSON manifest string.");
  let m;
  try{m=JSON.parse(input);}catch{reject("Malformed manifest JSON.");}
  record(m,["version","shot","fps","frames","renderer","assets","camera"],"manifest");
  if(m.version!==1||!slug(m.shot)||!integer(m.fps,1,120)||!integer(m.frames,1,432000)||m.frames/m.fps>3600) reject("Invalid version, shot, or frame timeline.");
  if(!["threejs","blender","godot"].includes(m.renderer)) reject("Unknown target renderer.");
  if(!Array.isArray(m.assets)||m.assets.length<1||m.assets.length>128) reject("Expected 1 to 128 assets.");
  const ids=new Set(),assets=m.assets.map(a=>asset(a,ids,m.frames));
  if(!Array.isArray(m.camera)||m.camera.length<1||m.camera.length>4096) reject("Expected camera keyframes.");
  let previous=-1;
  for(const k of m.camera){cameraFrame(k,m.frames,previous);previous=k.frame;}
  if(m.camera[0].frame!==0||previous!==m.frames-1) reject("Camera must cover the first and last frame.");
  const engineCamera=m.camera.map(k=>m.renderer==="blender"?{...k,position:convertBlender(k.position),target:convertBlender(k.target),up:convertBlender(k.up)}:{...k});
  return {status:"contract-validated",execution:"not-executed",version:1,shot:m.shot,renderer:m.renderer,coordinateSystem:"gltf-right-handed-y-up-meters",fps:m.fps,frames:m.frames,durationSeconds:m.frames/m.fps,assets,camera:m.camera,engineCamera,engineCoordinateSystem:m.renderer==="blender"?"right-handed-z-up-meters":"right-handed-y-up-meters",handoff:{path:`explainer/renders/${m.shot}-3d.mp4`,status:"not-rendered"},requiredChecks:["Verify source and destination real paths and actual SHA-256; refuse symlinks or existing destinations.","Validate self-contained GLB 2.0 and reject external resource URIs and unsupported required extensions.","Verify clip names, duration, rig and materials in target renderer; no automatic retargeting.","Use camera position, target, up and vertical FOV; map into renderer-native camera; check every interpolated frame for degeneracy.","Render in a dedicated explainer project using existing engine tools; verify video frame count, frame rate and visual fidelity before importing."]};
}
