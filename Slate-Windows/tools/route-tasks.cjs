'use strict';

// Run after cast-context. Keep routing labels next to their actual media inputs.
module.exports = function routeTasks(html) {
  function replace(before, after) {
    if (!html.includes(before) || html.indexOf(before) !== html.lastIndexOf(before)) {
      throw Error('Slate AI routing target changed: ' + before);
    }
    html = html.replace(before, () => after);
  }
  replace("{images:[...sh.blobs,target],modelTier:'default'}",
    "{images:[...sh.blobs,target],task:'compare'}");
  replace("S.sample.json(prompt,{modelTier:'quick'})",
    "S.sample.json(prompt,{task:'text'})");
  replace("${lines}`,{modelTier:'quick'})", "${lines}`,{task:'search'})");
  replace("async function vision(it,target,precise){",
    "async function vision(it,target,precise,followup=false){");
  replace("{images:[target],modelTier:precise?'default':'quick'}",
    "{images:[target],task:vid?'video':precise?'review':'image',...(followup?{followup:true}:{})}");
  // A single video thumbnail is a basic image task. Do not resubmit it for review.
  replace("if(!pr&&(+r?.conf||0)<0.6){const r2=await vision(it,target,true)",
    "if(it.kind==='image'&&!pr&&(+r?.conf||0)<0.6){const r2=await vision(it,target,true,true)");
  // A malformed follow-up must not replace a usable first pass.
  replace('if(r2)r=r2}', `if(r2 && !Array.isArray(r2) && ['char','scene','ref'].includes(r2.cat)
     && typeof r2.desc==='string' && r2.desc.trim() && typeof r2.label==='string' && r2.label.trim()
     && Array.isArray(r2.tags) && r2.tags.length && r2.tags.every(t=>typeof t==='string' && t.trim())
     && Number.isFinite(r2.conf) && r2.conf>=0 && r2.conf<=1)r=r2}`);
  return html;
};
