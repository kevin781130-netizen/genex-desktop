import {parseStudioProject,studioPreview} from "./studio-project.mjs";

const locks=new Set();

function prodError(code,message){throw Object.assign(new Error(message),{code});}

function runId(s){return typeof s==="string"&&/^[a-z][a-z0-9-]{0,47}$/.test(s)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(s);}

function taskList(p,preview){
 const tasks=[{id:"research",kind:"research",artifacts:["explainer/evidence/research.json"]},{id:"script",kind:"script",artifacts:["explainer/evidence/script.json"]}];
 for(const s of preview.shots){const id=s.id;tasks.push({id:`voice-${id}`,kind:"narration",shot:id,artifacts:[`explainer/narration/${id}/narration.wav`,`explainer/narration/${id}/whisper.json`,`explainer/narration/${id}/captions.srt`]},{id:`render-${id}`,kind:"render",shot:id,engine:s.engine,frames:s.endFrameExclusive-s.startFrame,artifacts:[`explainer/production/${id}.mp4`]});}
 tasks.push({id:"assemble",kind:"assemble",artifacts:["explainer/production/final.mp4","explainer/evidence/final-probe.json"]});
 return tasks.map(t=>({...t,state:"pending",attempt:0,evidence:[],error:null}));
}

function makeRun(p,preview,project,id,provider,model){
 if(!["lmstudio","ollama"].includes(provider)||typeof model!=="string"||!model.trim()||model.length>200)prodError("invalid-provider","Declare the actual local LM Studio or Ollama model.");
 if(preview.missing.length)prodError("incomplete-plan","Complete the saved planning fields before production.");
 return {version:1,project,id,provider,model,plan:JSON.stringify(p),revision:0,state:"ready",tasks:taskList(p,preview)};
}

function summary(r){
 const next=r.tasks.find(t=>t.state!=="reported");
 return {id:r.id,provider:r.provider,model:r.model,revision:r.revision,state:r.state,completed:r.tasks.filter(t=>t.state==="reported").length,total:r.tasks.length,next:next??null,independentVerified:false,tasks:r.tasks.map(t=>({id:t.id,state:t.state,attempt:t.attempt,error:t.error}))};
}

function evidenceList(raw,expected){
 let e;try{if(typeof raw!=="string"||raw.length>16000)throw Error();e=JSON.parse(raw);}catch{prodError("invalid-evidence","Expected evidence JSON array.");}
 if(!Array.isArray(e)||e.length!==expected.length)prodError("invalid-evidence","All expected artifacts must be reported.");
 const byPath=new Map();
 for(const x of e){if(!x||!expected.includes(x.path)||byPath.has(x.path)||typeof x.sha256!=="string"||!/^[a-f0-9]{64}$/.test(x.sha256)||!Number.isSafeInteger(x.bytes)||x.bytes<=0)prodError("invalid-evidence","Invalid artifact path, SHA-256 or byte count.");byPath.set(x.path,{path:x.path,sha256:x.sha256,bytes:x.bytes});}
 return expected.map(path=>byPath.get(path));
}

function transition(r,args,person=false){
 if(!Number.isSafeInteger(args.revision)||args.revision!==r.revision)prodError("stale-revision","Refresh run status before updating.");
 if(r.state==="awaiting-independent-review"||r.state==="canceled")prodError("terminal-run","Run has ended; create a separate run for changed input.");
 const t=r.tasks.find(x=>x.state!=="reported");
 if(!t)prodError("invalid-state","No pending task.");
 const op=args.operation;
 if(op==="cancel"){if(!person)prodError("person-required","Use the user action.");r.state="canceled";}
 else if(op==="claim"){
  if(r.state!=="ready"||t.state!=="pending"||args.task!==t.id)prodError("invalid-transition","Only the next pending task may be claimed.");
  t.state="running";t.attempt++;r.state="running";
 }else if(op==="report"||op==="fail"){
  if(r.state!=="running"||t.state!=="running"||args.task!==t.id||args.attempt!==t.attempt)prodError("invalid-transition","Match the current running task and attempt.");
  if(op==="report"){t.evidence=evidenceList(args.evidence,t.artifacts);t.state="reported";r.state=r.tasks.every(x=>x.state==="reported")?"awaiting-independent-review":"ready";}
  else{if(typeof args.error!=="string"||!args.error.trim()||args.error.length>1000)prodError("invalid-error","Describe the failed step.");t.error=args.error;t.state="failed";r.state="blocked";}
 }else if(op==="retry"){
  if(!person)prodError("person-required","Only a user may approve retry or interrupted-task recovery.");
  if(!["blocked","running"].includes(r.state)||!["failed","running"].includes(t.state)||t.attempt>=3)prodError("retry-refused","Retry requires failed/interrupted task and fewer than three attempts.");
  if(args.reconciled!==true)prodError("reconciliation-required","Confirm prior process stopped and partial outputs reconciled.");
  t.state="pending";t.error=null;t.evidence=[];r.state="ready";
 }else prodError("invalid-operation","Unknown run operation.");
 r.revision++;return r;
}

function assemblyPlan(p,preview){
 const [w,h]=p.aspect==="16:9"?[1920,1080]:[1080,1920];
 const inputs=[],filters=[],labels=[];
 for(const [i,s] of preview.shots.entries()){
  const frames=s.endFrameExclusive-s.startFrame;
  const samples=frames*48000/p.fps;
  inputs.push("-i",`explainer/production/${s.id}.mp4`);
  filters.push(`[${i}:v]setpts=PTS-STARTPTS[v${i}]`,`[${i}:a]asetpts=PTS-STARTPTS,apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB[a${i}]`);
  labels.push(`[v${i}][a${i}]`);
 }
 filters.push(`${labels.join("")}concat=n=${preview.shots.length}:v=1:a=1[v][a]`);
 const filterFile="explainer/production/assembly-filter.txt";
 return {status:"not-executed",workingDirectory:".",preconditions:["Independently probe each shot and require exact planned FPS, frame count, dimensions, H.264 yuv420p and AAC 48 kHz stereo; audio/video durations and start offsets must agree within one frame.","Verify narration is present and complete. Never truncate narration; revise the plan if it exceeds planned frames. The sample trim/pad only corrects codec boundary padding or silence.","Verify all real paths and trusted local binaries; refuse symlinks and existing filter/output files. Write filterText to filterFile as UTF-8 before running."],filterFile,filterText:filters.join(";\n")+"\n",expected:{width:w,height:h,fps:p.fps,frames:preview.frames},commands:[["ffmpeg","-nostdin","-n",...inputs,"-filter_complex_script",filterFile,"-map","[v]","-map","[a]","-r",String(p.fps),"-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac","-ar","48000","-ac","2","-movflags","+faststart","explainer/production/final.mp4"],["ffprobe","-v","error","-count_frames","-show_streams","-show_format","-of","json","explainer/production/final.mp4"]],output:"explainer/production/final.mp4",probeEvidence:"explainer/evidence/final-probe.json"};
}

function reviewPacket(r,p){
 if(r.state!=="awaiting-independent-review"||!r.tasks.length||r.tasks.some(t=>t.state!=="reported"))throw Object.assign(new Error("Production must report all tasks before independent review."),{code:"review-not-ready"});
 const artifacts=r.tasks.flatMap(t=>t.evidence);
 const expected=r.tasks.flatMap(t=>t.artifacts);
 if(artifacts.length!==expected.length||new Set(expected).size!==expected.length||new Set(artifacts.map(a=>a.path)).size!==artifacts.length||artifacts.some(a=>!expected.includes(a.path)||typeof a.sha256!=="string"||!/^[a-f0-9]{64}$/.test(a.sha256)||!Number.isSafeInteger(a.bytes)||a.bytes<=0))throw Object.assign(new Error("Incomplete or malformed artifact ledger."),{code:"invalid-review-evidence"});
 return {version:1,state:r.state,runId:r.id,revision:r.revision,producer:{provider:r.provider,model:r.model},plan:p,artifacts,publishAllowed:false,reviewerInstructions:["Use a separately trusted checkout of verify-media.py, not a producer-modified copy.","Freeze or snapshot the reviewed files and compare the plan with the saved user-approved project.","Run the mechanical checks in a read-only environment and keep the output outside the producer workspace.","Vera or an independent reviewer must examine every source claim, visual accuracy, actual narration, semantic sync, subtitle placement, and rights.","Do not interpret mechanical-pass as publication approval. No publication capability is implemented."]};
}

export async function production(name,args,ctx,person=false){
 if(!ctx?.project||!ctx.directory)prodError("no-project","Open dedicated explainer project.");
 if(ctx.signal?.aborted)prodError("canceled","Invocation canceled.");
 const id=args?.runId;if(!runId(id))prodError("invalid-run-id","Use a new safe lowercase run ID.");
 const key=`explainer-${id}`;
 if(locks.has(key))prodError("busy","Run update in progress; refresh.");
 locks.add(key);
 try{
  const p=parseStudioProject(await ctx.host("project.read",{path:"explainer-project.json"})),preview=studioPreview(p);
  const stored=await ctx.host("jobs.read",{id:key});
  if(name==="create"){
   if(!person)prodError("person-required","Create runs from the project panel.");
   if(stored!==null&&stored!==undefined)prodError("run-exists","Use a fresh run ID.");
   const r=makeRun(p,preview,ctx.project,id,args.provider,args.model);
   await ctx.host("jobs.write",{id:key,value:r});return summary(r);
  }
  if(!stored||stored.version!==1||stored.id!==id||stored.project!==ctx.project||!Array.isArray(stored.tasks))prodError("unknown-run","Run not found for this project.");
  const r=JSON.parse(JSON.stringify(stored));
  if(r.plan!==JSON.stringify(p))prodError("stale-plan","Saved project changed; create a fresh run. Existing evidence is not reusable automatically.");
  if(name==="status")return summary(r);
  if(name==="review-packet")return reviewPacket(r,p);
  if(name==="assembly-plan"){
   const t=r.tasks.find(x=>x.state!=="reported");
   if(t?.id!=="assemble"||t.state!=="running")prodError("invalid-transition","Claim assembly after all previous tasks report.");
   return assemblyPlan(p,preview);
  }
  if(name!=="update")prodError("invalid-operation","Unknown production operation.");
  transition(r,args,person);
  if(ctx.signal?.aborted)prodError("canceled","Invocation canceled before save.");
  await ctx.host("jobs.write",{id:key,value:r});return summary(r);
 }finally{locks.delete(key);}
}
