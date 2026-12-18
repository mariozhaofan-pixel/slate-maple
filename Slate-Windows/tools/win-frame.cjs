'use strict';

// Use the original window background underneath the Windows caption buttons.
// Keep the brand, collapse control and draggable top bar in the original shell.
const frame = `<style id="win-frame">
:root{--win-title-height:env(titlebar-area-height,32px)}
#win-titlebar{position:fixed;inset:0 0 auto;z-index:99;height:var(--win-title-height);
 background:linear-gradient(to bottom,rgba(7,10,18,.20),transparent);pointer-events:none}
#win-caption{position:absolute;top:0;left:env(titlebar-area-x,0px);height:100%;
 width:env(titlebar-area-width,calc(100% - 144px));-webkit-app-region:drag;app-region:drag;pointer-events:auto}
body #app{top:max(0px,calc(var(--win-title-height) - 6px))}
body #modal{top:var(--win-title-height)}
#modal .mc{max-height:calc(100vh - var(--win-title-height) - 48px)}
body #toasts{top:calc(var(--win-title-height) + 10px)}
body #drop{top:calc(var(--win-title-height) + 4px)}
body #cm{max-height:calc(100vh - var(--win-title-height) - 16px);overflow-y:auto}
:root:has(:fullscreen) #win-titlebar,:root:fullscreen #win-titlebar{display:none}
:root:has(:fullscreen),:root:fullscreen{--win-title-height:0px}
</style>`;

module.exports=function winFrame(html){
  if(html.includes('id="win-titlebar"'))return html;
  function patch(anchor,replacement){
    if(html.split(anchor).length!==2)throw Error('Missing or repeated caption anchor: '+anchor);
    html=html.replace(anchor,()=>replacement);
  }
  patch('</head>',frame+'\n</head>');
  patch('<body>','<body><div id="win-titlebar" aria-hidden="true"><div id="win-caption"></div></div>');
  patch("$('#mini').onclick=()=>$('#shell').classList.toggle('mini');",`$('#mini').onclick=()=>{
    const compact=$('#shell').classList.toggle('mini'), button=$('#mini');
    button.title=compact?'展开侧栏':'收起侧栏';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-expanded',String(!compact));
  };`);
  patch('m.style.top=Math.max(8,Math.min(y,innerHeight-m.offsetHeight-8))',
    "m.style.top=Math.max($('#win-titlebar').offsetHeight+8,Math.min(y,innerHeight-m.offsetHeight-8))");
  return html;
};

