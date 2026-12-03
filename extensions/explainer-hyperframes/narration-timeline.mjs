function failTimeline(message){throw Object.assign(new Error(message),{code:"invalid-narration-timeline"});}

function safeSlug(s){return typeof s==="string"&&/^[a-z][a-z0-9-]{0,47}$/.test(s)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(s);}

function cleanSpeech(s){return s.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,"");}

function srtTime(ms){const p=(n,w=2)=>String(n).padStart(w,"0");return `${p(Math.floor(ms/3600000))}:${p(Math.floor(ms/60000)%60)}:${p(Math.floor(ms/1000)%60)},${p(ms%1000,3)}`;}

export function narrationTimeline(input){
  if(typeof input!=="string"||input.length>524288) failTimeline("Expected bounded JSON.");
  let m;try{m=JSON.parse(input);}catch{failTimeline("Malformed JSON.");}
  if(!m||m.version!==1||!safeSlug(m.shot)||!Number.isInteger(m.fps)||m.fps<1||m.fps>120||!Number.isInteger(m.durationMs)||m.durationMs<1||m.durationMs>3600000||typeof m.script!=="string"||!cleanSpeech(m.script)||m.script.length>50000||!Array.isArray(m.segments)||!m.segments.length||m.segments.length>4096) failTimeline("Invalid narration metadata.");
  const words=[],captions=[];
  let lastEnd=0;
  for(const seg of m.segments){
    if(!seg||!Array.isArray(seg.words)||!seg.words.length) failTimeline("Word timestamps required for every segment.");
    let group=[];
    const flush=()=>{if(!group.length)return;captions.push({startMs:group[0].startMs,endMs:group.at(-1).endMs,text:group.map(w=>w.text).join("").trim()});group=[];};
    for(const w of seg.words){
      if(!w||typeof w.word!=="string"||!w.word.trim()||w.word.length>256||/[\u0000-\u001f\u007f]/.test(w.word)||typeof w.start!=="number"||typeof w.end!=="number"||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<=w.start) failTimeline("Invalid word timestamp.");
      const startMs=Math.round(w.start*1000),endMs=Math.round(w.end*1000);
      if(startMs<lastEnd||endMs<=startMs||endMs>m.durationMs||words.length>=20000) failTimeline("Overlapping, out-of-range, empty or excessive words.");
      const word={index:words.length,text:w.word,startMs,endMs,startFrame:Math.floor(startMs*m.fps/1000),endFrameExclusive:Math.ceil(endMs*m.fps/1000)};
      if(group.length&&(startMs-group.at(-1).endMs>=500||group.map(x=>x.text).join("").trim().length+w.word.trim().length>32||endMs-group[0].startMs>5000)) flush();
      group.push(word);words.push(word);lastEnd=endMs;
    }
    flush();
  }
  const transcript=words.map(w=>w.text).join("").trim();
  const exactNormalizedMatch=cleanSpeech(transcript)===cleanSpeech(m.script);
  const anchors=[],ids=new Set();
  if(m.anchors!==undefined&&!Array.isArray(m.anchors)) failTimeline("Anchors must be an array.");
  if((m.anchors?.length??0)>1000) failTimeline("Too many anchors.");
  for(const a of m.anchors??[]){
    if(!a||!safeSlug(a.id)||ids.has(a.id)||!Number.isInteger(a.wordIndex)||!words[a.wordIndex]) failTimeline("Invalid or duplicate animation anchor.");
    ids.add(a.id);const w=words[a.wordIndex];anchors.push({id:a.id,wordIndex:a.wordIndex,startMs:w.startMs,frame:w.startFrame});
  }
  const srt=captions.map((c,i)=>`${i+1}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${c.text}\n`).join("\n");
  return {status:exactNormalizedMatch?"timeline-ready":"review-required",execution:"not-executed",shot:m.shot,fps:m.fps,frames:Math.ceil(m.durationMs*m.fps/1000),durationMs:m.durationMs,exactNormalizedMatch,transcript,words,captions,anchors,srt,paths:{audio:`explainer/narration/${m.shot}/narration.wav`,alignment:`explainer/narration/${m.shot}/whisper.json`,subtitles:`explainer/narration/${m.shot}/captions.srt`},reviewReasons:exactNormalizedMatch?[]:["Script and recognized transcript differ after punctuation/spacing normalization; verify speech and spelling before using captions or anchors."],notes:["Word timestamps are ASR estimates, not verified phoneme or character alignment.","Adjacent words may share a video frame after quantization; SRT remains millisecond-based.","Verify actual audio, script accuracy and visual timing before publishing."]};
}
