'use strict';
const fs = require('node:fs');
const path = require('node:path');

module.exports = function videoAction(html) {
  if (html.includes('function analyzeVideo(')) throw Error('Slate video action already installed');
  const runtime = fs.readFileSync(path.join(__dirname, 'video-action-runtime.js'), 'utf8');
  function patch(anchor, replacement) {
    if (html.split(anchor).length !== 2) throw Error('Slate video action target changed: ' + anchor);
    html = html.replace(anchor, () => replacement);
  }
  const start = 'function cardMenu(it,x,y){';
  patch(start, runtime + '\n' + start);
  for (const handler of ["ic:'redo',run", 'click']) {
    const item = "{label:'重新识别（精准）'," + handler + ":()=>reclassify([it])}";
    const action = handler === 'click' ? handler : "ic:'film',run";
    patch(item, item + ",...(multi.length===1&&videoEligible(it)?[{label:'分析视频内容…'," +
      action + ":()=>analyzeVideo(it)}]:[])");
  }
  return html;
};
