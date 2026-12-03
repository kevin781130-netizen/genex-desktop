function bad(message){throw Object.assign(new Error(message),{code:"invalid-studio-project"});}

function slug(s){return typeof s==="string"&&/^[a-z][a-z0-9-]{0,47}$/.test(s)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(s);}

function str(s,n,required=false){return typeof s==="string"&&s.length<=n&&(!required||s.trim().length>0);}

function sourceURL(s){return /^https?:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?(?:[/?#][^\s\\\u0000-\u001f\u007f]*)?$/i.test(s);}

function renderer(engine,kind){if(engine!=="auto")return engine;if(["math","physics"].includes(kind))return "manim";if(["algorithm","motion-2d"].includes(kind))return "motion-canvas";if(kind==="3d")return "threejs";return "hyperframes";}

export function parseStudioProject(raw){
 if(typeof raw!=="string"||raw.length>262144)bad("Expected bounded JSON.");
 let p;try{p=JSON.parse(raw);}catch{bad("Invalid JSON.");}
 if(!p||p.version!==1||p.type!=="explainer"||!str(p.topic,300,true)||!str(p.audience,200)||!["zh-TW","en"].includes(p.language)||![24,25,30,60].includes(p.fps)||!["16:9","9:16"].includes(p.aspect)||!str(p.researchNotes,20000)||!str(p.script,50000)||!Array.isArray(p.sources)||p.sources.length>100||!Array.isArray(p.shots)||p.shots.length>200)bad("Invalid project metadata.");
 const sources=p.sources.map(s=>{if(!s||!slug(s.id)||!str(s.title,300,true)||!str(s.url,2048,true)||!sourceURL(s.url)||!str(s.claim,2000,true))bad("Invalid source reference.");return {id:s.id,title:s.title,url:s.url,claim:s.claim};});
 const refs=new Set(sources.map(s=>s.id));if(refs.size!==sources.length)bad("Duplicate source ID.");
 const ids=new Set();let frames=0;
 const shots=p.shots.map(s=>{
 if(!s||!slug(s.id)||s.id==="final"||ids.has(s.id)||!["general","math","physics","algorithm","data","motion-2d","3d"].includes(s.kind)||!["auto","hyperframes","manim","motion-canvas","threejs","blender","godot"].includes(s.engine)||!Number.isSafeInteger(s.frames)||s.frames<1||s.frames>p.fps*600||!str(s.visual,4000,true)||!str(s.narration,5000)||!Array.isArray(s.sourceIds)||s.sourceIds.length>100||s.sourceIds.some(i=>!refs.has(i))||new Set(s.sourceIds).size!==s.sourceIds.length)bad("Invalid shot, duplicate ID, or missing source reference.");
 ids.add(s.id);frames+=s.frames;return {id:s.id,kind:s.kind,engine:s.engine,frames:s.frames,visual:s.visual,narration:s.narration,sourceIds:s.sourceIds};});
 if(frames>p.fps*3600)bad("Timeline exceeds one hour.");
 return {version:1,type:"explainer",topic:p.topic,audience:p.audience,language:p.language,fps:p.fps,aspect:p.aspect,researchNotes:p.researchNotes,script:p.script,sources,shots};
}

export function studioPreview(p){
 let cursor=0;
 const shots=p.shots.map(s=>{const startFrame=cursor;cursor+=s.frames;return {id:s.id,engine:renderer(s.engine,s.kind),startFrame,endFrameExclusive:cursor,seconds:s.frames/p.fps,hasNarration:!!s.narration.trim(),sourceCount:s.sourceIds.length};});
 return {status:"planning-only",frames:cursor,seconds:cursor/p.fps,shots,missing:[...(!p.sources.length?["sources"]:[]),...(!p.script.trim()?["script"]:[]),...(!p.shots.length?["shots"]:[]),...shots.filter(s=>!s.hasNarration||!s.sourceCount).map(s=>`${s.id}: narration or source missing`)],verified:false};
}

export async function studioAction(name,args,ctx){
 if(!ctx?.project||!ctx.directory)throw Object.assign(new Error("Open a dedicated explainer project."),{code:"no-project"});
 if(ctx.signal?.aborted)throw Object.assign(new Error("Canceled."),{code:"canceled"});
 const path="explainer-project.json";
 if(name==="studio-load"){const project=parseStudioProject(await ctx.host("project.read",{path}));return {project,preview:studioPreview(project),path};}
 if(!["studio-preview","studio-save"].includes(name))throw Object.assign(new Error("Unknown action."),{code:"unknown-action"});
 const project=parseStudioProject(args?.manifest),preview=studioPreview(project);
 if(name==="studio-preview")return {project,preview,path};
 if(args?.dedicated!==true)throw Object.assign(new Error("Confirm dedicated project."),{code:"dedicated-required"});
 await ctx.host("project.write",{path,text:JSON.stringify(project,null,2)+"\n"});
 return {project,preview,path,saved:true};
}
