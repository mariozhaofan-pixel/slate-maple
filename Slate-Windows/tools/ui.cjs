'use strict';

// Build-time adapter. The renderer never receives the stored credential.
const { Converter } = require('opencc-js');
const simplify = Converter({ from: 'tw', to: 'cn' });

// Normalize for display only. A migrated record may still have its original Mac path.
function displayPath(path) {
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('/', '\\') : path;
}

function pathLabel(path, detail = false) {
  const text = esc(displayPath(path || '未设置'));
  const tag = detail ? 'dd' : 'span';
  return '<' + tag + ' class="path" title="' + text + '">' + text + '</' + tag + '>';
}

async function pickFolder(title, okLabel, start) {
  try { return (await window.slate.pickFolder(title, okLabel, start || '')) || null; }
  catch { toast('无法打开文件夹选择窗口。请检查磁盘是否可用。', 'warn'); return null; }
}

const AIMSG = {
  no_key: '请填写 OpenAI API 密钥',
  bad_key: '密钥无效或已失效，请检查后重试',
  bad_model: '模型不可用，请检查 OpenAI 项目的模型权限',
  storage_error: '无法加密保存或读取密钥，请检查当前 Windows 账户',
  rate_limited: 'OpenAI 请求过于频繁，请稍后重试',
  no_credit: 'OpenAI 项目额度不足，请检查 API 账单和限额',
  offline: '无法连接到 OpenAI，请检查网络或代理',
  refused: '模型拒绝处理本次请求',
  bad_input: '请求格式或文件大小不受支持',
  bad_json: '模型返回的数据格式有误'
};

async function fillAI(m) {
  const w = m.querySelector('#aiw');
  if (!w) return;
  const c = await window.claude.ai.get().catch(() => null);
  if (!c) { w.textContent = AIMSG.storage_error; return; }
  const has = !!c.hasKey?.openai;
  const env = c.keySource === 'environment';
  const msg = !has ? '尚未配置密钥，可离线整理素材。'
    : env ? '当前使用环境变量。停用后，系统变量仍会保留。' : '已用 Windows DPAPI 加密保存。留空可保留现有密钥。';
  w.innerHTML = `<div class="aig">
    <div class="oa-head"><b>OpenAI</b><span>api.openai.com</span></div>
    <div class="oa-routes">
      <span>自动分配</span>
      <dl>
        <dt>GPT-5.6 Terra</dt><dd>基础分类、标签、文字、AI 搜索和普通视频缩略图（单帧）</dd>
        <dt>GPT-6 Luna</dt><dd>精细识别、疑难图片复核和角色比对</dd>
        <dt>GPT-6.3 Astra</dt><dd>仅在单条视频中点击「分析视频内容」时使用</dd>
      </dl>
    </div>
    <label><span>API 密钥</span><input data-ai="key" type="password" autocomplete="new-password" spellcheck="false" placeholder="${has?'需要更换时再粘贴':'粘贴 OpenAI API 密钥'}"></label>
    <div class="row">
      <button class="btn sm pri" data-s="aisave">保存并测试</button>
      ${has?'<button class="btn sm" data-s="aiclr">'+(env?'停用环境密钥':'删除密钥')+'</button>':''}
      <span id="aist" role="status">${msg}</span>
    </div>
    <p class="oa-note">测试会查询可用模型，目录受限时可能发送简短测试文字，不发送素材。仅在确认缺少 Luna 权限时回退到 GPT-5.6 Terra。缺少 Terra 权限时，基础任务不会自动升级模型。</p>
    <p class="oa-note">启用识别后，Slate 可能向 OpenAI 发送图片预览、角色参考图和比对图片。缩略图生成失败时，可能发送小于 15 MB 的 PNG 或 JPEG 原图。</p>
    <p class="oa-note">普通视频识别只看缩略图。「分析视频内容」最多提取 24 帧发给 OpenAI，不上传原片或声音。多轮请求可能重复计费。</p>
    <p class="oa-note">识别还可能发送文件名、文本开头（最多 1800 字）、项目与角色资料及更正记录。AI 搜索会发送查询词和最近最多 1500 条素材的描述、标签等信息。API 按用量计费。</p>
  </div>`;
}

async function updateOpenAI(m, clear, reopen) {
  const w = m.querySelector('#aiw');
  const st = w?.querySelector('#aist');
  if (!st || w.dataset.busy) return;
  const input = w.querySelector('[data-ai="key"]');
  const key = input.value.trim();
  if (clear) {
    const confirm = await confirmBox('移除当前密钥？', '本机 Slate 将停止使用此密钥，其他应用和 OpenAI 账户不受影响。', '确认移除', true);
    if (!confirm) { reopen(); return; }
    try {
      await window.claude.ai.set({ provider: 'openai', clearKey: true });
      S.set.ai = false; S.aiOff = true; saveSet();
    } catch { toast(AIMSG.storage_error, 'err'); }
    reopen();
    return;
  }
  w.dataset.busy = 'true';
  for (const el of w.querySelectorAll('input,button')) el.disabled = true;
  st.textContent = '正在保存并测试…';
  st.className = '';
  let saved = false;
  let testMessage = '';
  try {
    await window.claude.ai.set({ provider: 'openai', key });
    input.value = '';
    saved = true;
    const test = await window.claude.ai.test();
    testMessage = test?.message || '连接成功。';
    S.aiOff = false;
  } catch (error) {
    const msg = AIMSG[error?.code] || (saved ? '测试未通过，请检查网络、模型和密钥。' : '保存失败，请检查设置。');
    if (saved && st.isConnected) await fillAI(m);
    const result = w.querySelector('#aist');
    if (result) { result.textContent = msg; result.className = 'bad'; }
    return;
  } finally {
    delete w.dataset.busy;
    for (const el of w.querySelectorAll('input,button')) el.disabled = false;
  }
  if (!st.isConnected) return;
  await fillAI(m);
  const result = w.querySelector('#aist');
  if (!result?.isConnected) return;
  result.dataset.testMessage = testMessage;
  result.textContent = testMessage + (S.set.ai ? ' 已启用 AI 识别。' : ' 勾选上方「启用 AI 识别」即可使用。');
  result.className = 'good';
  if (!S.set.ai) return;
  const pend = S.items.filter(i => i.cat === 'inbox' && !i.bad && !i.lock && (i.kind === 'image' || i.kind === 'video') && !['new', 'thinking'].includes(i.st));
  if (pend.length) {
    const go = await confirmBox('待分类中有 ' + pend.length + ' 个素材', '现在交给 OpenAI 识别吗？将发送相关资料并消耗 API 额度。', '开始识别', false, '暂不识别');
    if (go) reclassify(pend);
    reopen();
  }
  if (!S.paused) pump();
}

const css = `<style id="windows-ui">
  :root{--ui:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;--num:"Bahnschrift","Arial Narrow","Microsoft YaHei UI",sans-serif}
  #nav{padding-top:28px}
  /* Match the condensed Mac numerals without changing the folder or its animation. */
  .fd .fd-n[data-len]{transform-origin:left center}
  .fd .fd-n[data-len="3"]{transform:scaleX(.72)}
  .fd .fd-n[data-len="4"]{transform:scaleX(.62)}
  .fd .fd-n[data-len="5"]{transform:scaleX(.58)}
  .fd .fd-n[data-len="6"]{transform:scaleX(.44)}
  .fd .fd-n[data-len="7"]{transform:scaleX(.35)}
  .bn{font-size:24px;letter-spacing:.065em}
  .bn small{font-size:11px;margin-top:3px;letter-spacing:.05em}
  .hcta{flex-wrap:wrap;gap:10px}
  .hcta div{min-width:260px}
  .hcta b{margin-bottom:4px}
  .hcta span{line-height:1.6}
  #aiw .aig label{grid-template-columns:72px minmax(0,1fr)}
  .aig label>span,.tg small,.aig #aist,.aig .oa-note{color:var(--mute);line-height:1.55}
  .aig .oa-note{font-size:12px;margin:0}
  .oa-routes{display:grid;grid-template-columns:72px minmax(0,1fr);gap:10px;line-height:1.6;font-size:12px;color:var(--mute)}
  .oa-routes dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:3px 12px;margin:0}
  .oa-routes dt{color:var(--ink);font-weight:600}
  .oa-routes dd{margin:0}
  .aig .row:has(#aist){flex-wrap:wrap}
  #aiw .aig #aist{flex:1 1 230px}
  .oa-head{display:flex;align-items:center;gap:10px;font-size:14px}
  .oa-head span{font-size:12px;color:var(--mute)}
  .aig input:focus-visible,.btn:focus-visible,.ni:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
  .aig button:disabled{cursor:wait;opacity:.65}
  .tg input{flex:none}
  .sscroll{padding:3px 8px 3px 3px}
  .info dd.path,.row span.path{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:text}
  .search .kbd{white-space:nowrap}
</style>`;

const terms = {
  '資料夾':'文件夹','檔案':'文件','檔名':'文件名','原檔':'原文件','名單檔':'名单文件','廢紙簍':'回收站',
  '專案':'项目','匯入':'导入','匯出':'导出','儲存':'保存','設定':'设置','縮圖':'缩略图',
  '搜尋':'搜索','關鍵字':'关键词','自訂':'自定义','貼上':'粘贴','選單':'菜单','視窗':'窗口','剪輯軟體':'剪辑软件',
  '剪貼簿':'剪贴板','螢幕':'屏幕','程式':'程序','影片':'视频','聲音檔':'音频文件','環境變數':'环境变量',
  '重新整理':'刷新','收件匣':'收件箱','上傳托盤':'上传托盘','繁體中文':'简体中文','拖曳':'拖动','拷貝':'复制',
  '精準':'精准','按鈕':'按钮','監看':'监控','监看':'监控','滑鼠':'鼠标','連線':'连接','建立':'创建','歸檔':'归档','檔':'文件'
};
const word = new RegExp(Object.keys(terms).join('|'), 'g');

function localize(html) {
  // Keep protocol values, existing Mac directory names and the pointer file intact.
  // Only static CJK source fragments are translated, never live strings from the index.
  return html.replace(/dir:'[^']*'|_上傳順序|_收件匣|J\(S\.home,'Movies','素材庫'\)|[\u3400-\u9fff]+/gu, text => {
    if (/^(?:dir:|_|J\()/.test(text)) return text;
    return simplify(text.replace(word, w => terms[w]));
  });
}

function replaceBlock(html, a, b, code) {
  const start = html.indexOf(a), end = html.indexOf(b, start + a.length);
  if (start < 0 || end < 0) throw new Error('Slate UI: missing source anchor ' + a);
  return html.slice(0, start) + code + '\n' + html.slice(end);
}

module.exports = function windowsUI(html) {
  html = replaceBlock(html, 'function pickFolder(title,okLabel,start)', 'function openSettings()', [
    displayPath.toString(), pathLabel.toString(), pickFolder.toString(),
    'const AIMSG=' + JSON.stringify(AIMSG) + ';', fillAI.toString(), updateOpenAI.toString()
  ].join('\n'));
  html = replaceBlock(html, "if(k==='aisave')", 'if(t.dataset.ai)return;', `if(k==='aisave'||k==='aiclr'){await updateOpenAI(m,k==='aiclr',reopen);return}};
  const onChange=async e=>{const t=e.target;`);
  html = replaceBlock(html, '<span>匯入後自動識別<small>', '</small></span></label></div>${window.claude?.mac', `<span>启用 AI 识别<small>自动识别新导入的素材，并开启 AI 搜索。关闭后只在本机按规则分类。</small></span></label><label class="tg"><input type="checkbox" data-k="precise" \${s.precise?'checked':''}><span>精准模式<small>开启后图片直接用 Luna 精细识别。默认用 Terra 初分，疑难图片交给 Luna 复核。`);
  html = html
    .replace(/<meta name="claude:search"[^>]*>\s*/,'')
    .replace(/<script type="application\/json" id="claude-artifacts-manifest">.*?<\/script>/,'')
    .replace('lang="zh-Hant"', 'lang="zh-CN"')
    .replace('<title>Slate</title>', '<title>Slate · 导演素材库</title>')
    .replace('</head>', css + '</head>')
    .replace('Slate<small>素材庫', 'Slate<small>导演素材库')
    .replace('id="setb"', 'id="setb" title="设置 (Ctrl+,)"')
    .replace('id="impb"', 'id="impb" title="导入文件 (Ctrl+O)"')
    .replace("if(e.key==='Escape'&&!$('#modal').hidden){closeModal();return}", "if(e.key==='Escape'&&!$('#modal').hidden){const cancel=$('#modal [data-m=\"no\"]');if(cancel)cancel.click();else $('#modal').click();return}")
    .replace("if(t.dataset.k==='ai'&&t.checked)S.aiOff=false;", "if(t.dataset.k==='ai'){if(t.checked)S.aiOff=false;const status=m.querySelector('#aist.good');if(status)status.textContent=(status.dataset.testMessage||'')+(t.checked?' 已启用 AI 识别。':' 已关闭 AI 识别。');}")
    .replace(/<span class="path">\$\{esc\(S\.root\.replace[^}]+\}<\/span>/, '${pathLabel(S.root)}')
    .replace(/<span class="path">\$\{s\.watch\?[^}]+\}<\/span>/, '${pathLabel(s.watch)}')
    .replace('<dt>位置</dt><dd>${esc(it.rel)}</dd>', '<dt>位置</dt>${pathLabel(pathOf(it),true)}')
    .replace(/<dt>原本在<\/dt><dd>\$\{esc\(it\.orig\.replace[^}]+\}<\/dd>/, '<dt>原位置</dt>${pathLabel(it.orig,true)}')
    .replace("it.orig&&it.orig.includes('/')", "it.orig&&(it.orig.includes('/')||it.orig.includes('\\\\'))")
    .replace("确认监看此文件夹？',d+", "确认监看此文件夹？',displayPath(d)+")
    .replace("切换到以下素材库并重新加载？\\n'+root+", "切换到以下素材库并重新加载？\\n'+displayPath(root)+")
    .replace("找不到素材库，请连接原磁盘后重试。\\n'+S.root)", "找不到素材库，请连接原磁盘后重试。\\n'+displayPath(S.root))")
    .replace("已保留原件：'+a,", "已保留原件：'+displayPath(a),")
    .replace("+(cta?'|c':'')", "+(cta?(S.set?.ai?'|ai':'|local'):'')")
    .replace('把亂放的素材整個搬進來，AI 會自動分進下面這些資料夾。', "拖入或选择文件会保留原件，整理或监控文件夹会移动原件。AI 识别${S.set?.ai?'已开启':'已关闭'}。")
    .replace('<button class="btn pri" id="home-imp">', '<button class="btn" id="home-ai">AI 设置</button><button class="btn pri" id="home-files">选择文件</button><button class="btn" id="home-imp">')
    .replace("if(e.target.closest('#home-imp'))", `if(e.target.closest('#home-files')){$('#fpick').click();return}
  if(e.target.closest('#home-ai')){openSettings();mFocusAI();return}
  if(e.target.closest('#home-imp'))`)
    .replace('按右上角「匯入」整理一個亂放的資料夾，或在設定裡指定監看資料夾，新下載的素材會自動進來。','通过右上角「导入」选择文件可保留原件。整理或监控文件夹会移动原件。')
    .replace('指定下載資料夾，新素材一出現就自動收進來','自动将新素材移入库中，原文件会被移走')
    .replace('選一個亂放的資料夾，裡面的素材整個搬進來分類','将文件夹中的素材移入库中，原文件会被移走')
    .replace('選幾個檔案','选择文件')
    .replace('你在 Finder 裡自己放進素材庫的檔案也會被認出來','扫描在资源管理器中添加的素材')
    .replace('檔案會進 macOS 的廢紙簍，之後還能救回來。','文件将移到 Windows 回收站。')
    .replaceAll('，AI 正在分類`', '，正在整理`')
    .replace('新素材會先到這裡，AI 認完就自動搬到對的分類。','新素材先放在这里，随后按规则或 AI 识别结果归类。')
    .replace('AI 認完','识别完成后')
    .replace('搜尋，或描述要找的素材','搜索素材')
    .replaceAll("?'Enter 交給 AI':'⌘F'", "?(S.set?.ai?'Enter 交给 AI':'本地搜索'):'Ctrl+F'")
    .replace("if(s.classList.contains('has')===has)return;", "if(s.classList.contains('has')===has&&s.dataset.aiSwitch===String(!!S.set?.ai))return;s.dataset.aiSwitch=String(!!S.set?.ai);")
    .replace('換個關鍵字，或按 Enter 讓 AI 用意思找。','换个关键词试试。启用 AI 后，按 Enter 可进行语义搜索。')
    .replace('Claude 用量','OpenAI API 用量')
    .replace('Claude 登入過期了，重新登入後按左下角繼續','OpenAI 凭据已过期，请在设置中更新密钥')
    .replace("if(!C){startDemo();gate(`<div style=\"flex:1\"><h3>這是 Slate 的預覽</h3><p>在 Claude 桌面 App 裡打開這個頁面，從選單選「安裝成 App」，就能管理你電腦上的素材。</p></div>`);return}", "if(!C){gate('<p>Windows 接口未加载，请从 Slate.exe 重新启动。</p>',true);return}")
    .replaceAll('⌘⇧G','Ctrl+Shift+G').replaceAll('⌘','Ctrl+').replaceAll('Finder','资源管理器');
  if (html.includes('if(!desk?.fs){startDemo();')) {
    html = replaceBlock(html, 'if(!desk?.fs){startDemo();','S.desk=desk;F=desk.fs;', "if(!desk?.fs){gate('<p>无法初始化文件接口，请重新启动 Slate。</p>',true);return}");
  }
  if (html.includes("const ask=()=>{if(st==='denied')")) {
    html = replaceBlock(html, "const ask=()=>{if(st==='denied')", "ask()})();", "const ask=()=>gate('<p>无法读取素材库，请检查 Windows 文件权限。</p>',true);");
  }
  html = html.replace("document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f')", `
function mFocusAI(){document.querySelector('#modal [data-k="ai"]')?.scrollIntoView({block:'start'})}
document.addEventListener('keydown',e=>{
  if(e.ctrlKey&&!e.shiftKey&&!e.altKey&&!e.repeat&&S.ready&&$('#modal').hidden){
    if(e.key.toLowerCase()==='o'){e.preventDefault();$('#fpick').click();return}
    if(e.key===','){e.preventDefault();openSettings();return}
  }
  if($('#modal').hidden&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f')`);
  return localize(html);
};
