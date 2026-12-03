import {production} from "./production.mjs";
import {studioAction} from "./studio-project.mjs";
import {narrationTimeline} from "./narration-timeline.mjs";
import {sceneContract} from "./scene-contract.mjs";

function fail(code,message){throw Object.assign(new Error(message),{code});}

function selectEngine(engine="auto",kind="general"){
  if(!["general","math","physics","algorithm","data","motion-2d"].includes(kind)) fail("invalid-kind","Unknown content kind.");
  if(!["auto","hyperframes","manim","motion-canvas"].includes(engine)) fail("invalid-engine","Unknown render engine.");
  if(engine!=="auto") return engine;
  if(["math","physics"].includes(kind)) return "manim";
  if(["algorithm","motion-2d"].includes(kind)) return "motion-canvas";
  return "hyperframes";
}

function renderPlan(engine,stage,shot){
  if(engine==="hyperframes"){
    const commands=[["hyperframes","--version"],["hyperframes","doctor"],["hyperframes","lint"],["hyperframes","check"]];
    const output=shot==="default"?"renders/explainer.mp4":`renders/${shot}.mp4`;
    if(stage==="render") commands.push(["hyperframes","render","--output",output]);
    return {workingDirectory:"explainer",mode:"cli",commands,output:stage==="render"?`explainer/${output}`:null};
  }
  if(engine==="manim"){
    const commands=[["manim","--version"],["manim","render","--help"]];
    if(stage==="render") commands.push(["manim","render","-qh","--format","mp4","--media_dir",`media/${shot}`,"-o",shot,"scene.py","ExplainerScene"]);
    return {workingDirectory:`explainer/manim/${shot}`,mode:"cli",commands,output:null,artifact:stage==="render"?{directory:`explainer/manim/${shot}/media/${shot}`,filename:`${shot}.mp4`,selection:"exactly-one-final-file-excluding-partial_movie_files"}:null};
  }
  return {workingDirectory:`explainer/motion-canvas/${shot}`,mode:"browser-editor",commands:[["node","--version"],["npm","ls","--depth=0","@motion-canvas/core","@motion-canvas/2d","@motion-canvas/vite-plugin","@motion-canvas/ffmpeg"]],output:null,artifact:stage==="render"?{directory:`explainer/motion-canvas/${shot}/output`,filenameExtension:".mp4",selection:"exactly-one-new-final-file"}:null,nextAction:stage==="render"?"Verify local Vite startup script, start on loopback, select Video (FFmpeg) exporter in editor, export, verify artifact. Browser automation is not provided by this adapter.":null};
}

export async function activate(){
  return {async action(name,args,ctx){if(name==="production-create") return production("create",args,ctx,true);if(name==="production-status") return production("status",args,ctx,true);if(name==="production-retry") return production("update",{...args,operation:"retry"},ctx,true);if(name==="production-cancel") return production("update",{...args,operation:"cancel"},ctx,true);return studioAction(name,args,ctx);},async tool(name,args,ctx){
    if(name!=="workflow"&&name!=="scene-contract"&&name!=="narration-timeline"&&name!=="production") fail("unknown-tool","Unknown explainer tool.");
    if(!ctx?.project||!ctx.directory) fail("no-project","Open a dedicated explainer project first.");
    if(ctx.signal?.aborted) fail("canceled","Invocation canceled.");
    if(name==="production") return production(args?.command,args,ctx);
    if(name==="scene-contract") return sceneContract(args?.manifest);
    if(name==="narration-timeline") return narrationTimeline(args?.manifest);
    if(args?.stage!=="check"&&args?.stage!=="render") fail("invalid-stage","Stage must be check or render.");
    const shot=args.shot===undefined?"default":args.shot;
    if(typeof shot!=="string"||!/^[a-z][a-z0-9-]{0,47}$/.test(shot)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(shot)) fail("invalid-shot","Shot must be a safe lowercase slug.");
    const engine=selectEngine(args.engine,args.kind);
    const plan=renderPlan(engine,args.stage,shot);
    return {status:"not-executed",engine,stage:args.stage,shot,...plan,rules:[
      "Use a dedicated explainer workspace, never an existing game or drama project.",
      "Use only explicitly installed local runtimes; verify supported flags and package scripts.",
      "Check all input, workspace, and output real paths; refuse symlinks and paths escaping the project.",
      "Stop on first failure; never overwrite outputs. Require a fresh output location or refuse.",
      "Execute argv through Genex sandbox, never interpolate a shell string.",
      "No package installation, cloud rendering or publishing without separate approval.",
      "Verify exactly one final MP4 when rendering; reject intermediate clips. Check duration, streams and visual samples.",
      "A plan is not a render. Report actual evidence; browser-editor export requires additional execution."
    ]};
  }};
}
