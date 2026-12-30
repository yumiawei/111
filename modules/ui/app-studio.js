// Portable works are declarative instructions, or an HTML page rendered
// directly in the run page (no iframe). NOTE (2026-12-30): in the user's
// Via browser every iframe variant (sandboxed/srcdoc/Blob, with or without
// CSP) rendered the work but never executed its main <script>, so buttons
// were dead. HTML works therefore render inline with scoped styles and
// shadowed globals; that is NOT a hard security boundary against a
// malicious work, so the install preview tells the user to only import
// works she generated herself.
((W)=>{
  'use strict';
  const {data,uid,save,el,btn,input,select,field,pick,row,note,heading,notice,chat,chats,close,refresh,action,icon,section,emptyState}=W;
  const page=(view,...args)=>W.workspace('studio',view,...args);
  const permissions={history:'读取该角色的近期单聊记录',memory:'读取该角色的记忆',album:'读取对该角色可见的相册描述',send:'以角色身份在单聊中发送文字'};
  const kinds={text:'文本框',number:'数字框',memo:'多行输入',display:'显示文字',button:'按钮'};
  const ops={set:'写入',add:'累加',append:'追加一行',toggle:'切换',clear:'清空',ask:'由 AI 生成',send:'角色发到单聊'};
  const format='ephone-app-1';
  // Bind to static, local controls only. A file can never supply a selector,
  // event handler, URL, or a request to click a native control.
  const controls=new Map();
  const registry=new WeakMap();
  document.addEventListener('DOMContentLoaded',()=>{
    const forbidden=/(?:auth|settings|security|password|lock|grant|permission|restore|backup|account|login|logout|export|import|api-|delete|remove|confirm|close|cancel|back-btn|reset|clear|pay-|purchase|camera|upload|report|file-picker|update|recovery|^pw-)/i;
    for(const node of document.querySelectorAll('.screen button[id],.screen .action-btn[id],.screen .action-button[id]')){
      const root=node.closest('.char-screen,.screen');
      if(!root?.id||root.id==='home-screen'||node.closest('.modal,#chat-settings-screen,#api-settings-screen')||forbidden.test(root.id+' '+node.id))continue;
      if(node.id==='chat-settings-btn'||node.id==='back-to-list-btn'||node.id==='send-btn')continue;
      const label=(node.title||node.getAttribute('aria-label')||node.textContent).trim().replace(/\s+/g,' ');
      const screen=(root.querySelector('.header > span:nth-child(2),.header h1,.header h2')?.textContent||'').trim();
      if(!label||label.length>36||(!screen&&label.length===1))continue;
      const k='control:'+node.id;
      if(k.length>100||controls.has(k))continue;
      controls.set(k,'功能 · '+(screen&&screen.length<24?screen+' / ':'')+label);
      registry.set(node,k);
    }
  });
  const sample=()=>({format,name:'日常记录',description:'写下今天的事，点记录保存在这里。',target:'',permissions:[],prompt:'',
    blocks:[{kind:'text',key:'entry',label:'今天发生了什么'},{kind:'button',label:'记录',op:'append',to:'list',value:'{{entry}}'},
      {kind:'display',label:'我的记录',value:'{{list}}'}]});
  function checkKeys(v,keys){
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw Error('作品包含无法识别的指令或额外数据。');
  }
  function clean(s,max=4000){
    if(s==null)return '';
    if(typeof s!=='string'||s.length>max)throw Error('文字格式或长度不合适。');
    return s.trim();
  }
  function key(s){
    if(!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(s)||Object.hasOwn(Object.prototype,s))throw Error('变量名请用英文字母开头，只含字母、数字和下划线。');
    return s;
  }
  function validate(source){
    checkKeys(source,['format','name','description','target','permissions','prompt','blocks','html']);
    if(source.format!==format||!clean(source.name,60))throw Error('需要填写应用名称并使用小手机作品格式。');
    const d={format,name:clean(source.name,60),description:clean(source.description),target:clean(source.target,100),prompt:clean(source.prompt),html:clean(source.html,200000),permissions:[],blocks:[]};
    if(d.target&&!Object.hasOwn(apps(),d.target))throw Error('本机没有对应的原应用或功能。');
    if(!Array.isArray(source.permissions)||source.permissions.some(k=>!Object.hasOwn(permissions,k)))throw Error('权限声明不正确。');
    d.permissions=[...new Set(source.permissions)];
    if(source.blocks!=null&&(!Array.isArray(source.blocks)||source.blocks.length>100))throw Error('请检查作品中的控件。');
    source.blocks=source.blocks||[];
    for(const b of source.blocks){
      checkKeys(b,['kind','key','label','value','op','to']);
      if(!Object.hasOwn(kinds,b.kind))throw Error('不支持这种控件。');
      const block={kind:b.kind,label:clean(b.label,200)};
      if(['text','number','memo'].includes(b.kind))block.key=key(clean(b.key));
      if(['display','button'].includes(b.kind))block.value=clean(b.value);
      if(b.kind==='button'){
        if(!Object.hasOwn(ops,b.op))throw Error('不支持这个按钮指令。');
        block.op=b.op;
        if(b.op!=='send')block.to=key(clean(b.to));
        if(b.op==='send'&&!d.permissions.includes('send'))throw Error('请声明发送单聊文字的权限。');
      }
      d.blocks.push(block);
    }
    if(d.prompt&&!d.permissions.includes('send'))throw Error('聊天联动需要声明单聊发言权限。');
    if(!d.blocks.length&&!d.prompt&&!d.html)throw Error('请添加控件、聊天联动或 HTML 页面。');
    return d;
  }
  const serialize=d=>JSON.stringify(validate(d),null,2);
  function parse(raw){
    if(typeof raw!=='string'||raw.length>600000)throw Error('作品文件过大。');
    let value;
    try{value=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/```$/,''));}catch{throw Error('内容不是完整的 JSON 作品，请检查括号和引号。');}
    return validate(value);
  }
  function apps(){
    const all={'':'独立应用',...W.homeApps(),...Object.fromEntries(controls)};
    delete all['app-studio'];
    return all;
  }
  const rights=d=>d.permissions.map(k=>permissions[k]).join('、')||'不读取角色私人资料';
  const values=w=>data.privateData[w.id]||{};
  // Two separate switches per chat: grants.works = app-use grant (ask/send
  // inside the work), grants.autoWorks = opt-in single-chat auto-reply
  // (afterSend). Existing grants keep app use; auto-reply defaults off
  // until explicitly enabled, so HTML works never auto-reply by default.
  const active=(w,id)=>w.enabled&&data.works.includes(w)&&W.grants(id).works?.includes(w.id);
  const autoActive=(w,id)=>Boolean(active(w,id)&&w.def.prompt&&W.grants(id).autoWorks?.includes(w.id));
  function monogram(d){
    const mark=el('span','pw-monogram',Array.from(d.name)[0]);
    mark.setAttribute('aria-hidden','true');
    mark.dataset.tint=String(d.name.codePointAt(0)%4);
    return mark;
  }
  function describe(main,d){
    main.append(el('div','pw-work-head',monogram(d),el('div','',heading(d.name),note(d.target?'修改入口 · '+apps()[d.target]:'独立应用'))));
    if(d.description)main.append(el('div','pw-text',d.description));
    if(d.html)main.append(note('🎀 HTML 小应用 · 请只导入你自己让 AI 生成的作品，不要导入陌生人给的 HTML 作品。'));
    main.append(section('将使用的权限','shield'),note(rights(d)));
    if(d.prompt)main.append(section('聊天提示词','link'),el('div','pw-text',d.prompt));
    for(const b of d.blocks)if(['ask','send'].includes(b.op))main.append(note(ops[b.op]+' · '+b.value));
    main.append(el('div','pw-hint',note('两个开关分开的哦：在聊天设置里开启「应用里使用」后，才能在应用里召唤角色、发到单聊；「单聊自动回复」是另一个开关，默认关闭，关着时你在单聊发消息应用不会自动回复。生成时会把角色设定、作品里填写的内容和已授权资料发给你配置的 AI 服务，可能产生费用。作品不能指定联网地址。')));
  }
  function install(d,old=null,back=studio){
    const main=page('review','检查作品',back);
    describe(main,d);
    main.append(action('eye','预览并试用',()=>run({id:uid(),def:d,enabled:false},()=>install(d,old,back),true),'pw-secondary'),
      btn(old?'确认修改':'确认安装',async()=>{
        if(old){
          for(const g of Object.values(data.grants)){g.works=(g.works||[]).filter(id=>id!==old.id);g.autoWorks=(g.autoWorks||[]).filter(id=>id!==old.id);}
          data.works[data.works.indexOf(old)]={id:old.id,enabled:old.enabled,def:d};
        }else data.works.push({id:uid(),enabled:true,def:d});
        await save();refresh();await studio();notice('已保存到本机。');
      },'pw-primary'));
    if(old)main.append(note('修改作品后，「应用里使用」和「单聊自动回复」都需要重新开启。已填写的内容仍保留。'));
  }
  function share(w){
    const main=page('share','导出作品',studio);
    describe(main,w.def);
    main.append(note('只分享下面的功能、界面和提示词。请检查自己编写的文字中是否含有隐私。运行记录、角色、设置和授权不会打包。'));
    const code=input('导出内容',serialize(w.def),'textarea');code.className='pw-code';code.readOnly=true;
    main.append(code,btn('下载作品文件',()=>{
      const a=el('a');a.href=URL.createObjectURL(new Blob([serialize(w.def)],{type:'application/json'}));
      a.download=w.def.name.replace(/[^\p{L}\d_-]/gu,'_')+'.ephoneapp';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    },'pw-primary'));
  }
  function codeEditor(source,old=null,back=studio){
    const main=page('code',source?'编写作品代码':'导入作品',back);
    const area=input('粘贴作品代码或 AI 结果',source?JSON.stringify(source,null,2):'','textarea');
    area.className='pw-code';area.spellcheck=false;
    if(!source){
      const file=input('选择作品','','file');file.accept='.ephoneapp,.json,.txt';
      file.onchange=W.safe(async()=>{const f=file.files[0];if(!f)return;if(f.size>600000)throw Error('文件过大。');area.value=await f.text();});
      main.append(field('选择作品文件',file));
    }
    main.append(el('div','pw-hint',icon('code'),note('JSON 是描述界面和操作的文字格式。带 html 字段的作品是 HTML 小应用，请只导入你自己让 AI 生成的，不要导入陌生人给的。')),area,
      btn('检查并预览',()=>install(parse(area.value),old,()=>codeEditor(parse(area.value),old,back)),'pw-primary'),
      action('layout','切换到可视化编辑',()=>{const parsed=parse(area.value);if(parsed.html){notice('HTML 小应用请用代码编辑，可视化编辑会弄丢页面。');return;}visual(parsed,old);},'pw-secondary'));
    const help=el('details','',el('summary','','作品指令说明'),el('p','pw-text',manual()));
    main.append(help);
  }
  function manual(){
    return '请制作可导入 EPhone 的独立 JSON 对象，只返回 JSON。按此例的字段填写：\n'+JSON.stringify(sample())+
      '\n控件 kind 可用 '+JSON.stringify(kinds)+'。输入控件用 key 保存变量。display 的 value 或按钮的 value 用 {{变量名}} 引用保存值，{{role}} 表示所选角色名字，{{date}} 表示日期。变量用英文字母和数字。按钮 op 可用 '+JSON.stringify(ops)+
      '，to 为写入变量名，send 不需要 to。ask 将 value 作为提示词，生成文字。prompt 是可选的单聊自动回复说明：只有用户另外开启「单聊自动回复」开关时才会在单聊发消息后触发，默认不触发；不需要就留空。permissions 按需填入权限名数组：'+JSON.stringify(permissions)+'。单聊回复或 send 需要 send。target 留空表示新应用，也可以填以下入口编号：'+JSON.stringify(W.homeApps())+
      '。也可以做漂亮的 HTML 小应用：加一个 html 字段，值是单文件 HTML（内嵌 CSS 和 JS、全中文、粉色圆润好看、手机宽度适配），此时 blocks 可留空数组。HTML 直接在页面里运行，不要引用外部地址或图片、不要联网请求。HTML 里可用 window.ephone.ask(提示词) 返回 Promise 生成文字（走主 API、需用户选好已授权角色）、window.ephone.send(文字) 发到单聊（需 permissions 含 send）、window.ephone.role() 返回 Promise 得到所选角色名。';
  }
  function aiEditor(old=null){
    const main=page('ai','让 AI 制作',studio);
    const need=input('说说希望做什么，点击后要发生什么','','textarea');
    const guide=input('发给其他 AI 的说明','','textarea');guide.readOnly=true;
    const update=()=>guide.value=manual()+(old?'\n请修改这个作品：'+serialize(old.def):'')+'\n需求：'+need.value;
    need.oninput=update;update();
    main.append(section('你的想法','magic'),need,action('magic','用小手机里的 AI 制作',async()=>{
      if(!need.value.trim())throw Error('请先填写想法。');
      const d=await W.ask(guide.value,{},null,'制作应用');
      if(guide.isConnected)codeEditor(d,old);
    },'pw-primary'),section('使用其他 AI','copy'),note('复制说明给你选择的 AI，再把结果粘贴回来。'),guide,
      el('div','pw-pair',btn('复制说明',async()=>{try{await navigator.clipboard.writeText(guide.value);notice('已复制');}catch{guide.select();}}),btn('粘贴 AI 结果',()=>codeEditor(null,old))));
  }
  function visual(def,old=null){
    const d=structuredClone(def),main=page('editor','制作应用',studio);
    const name=input('应用名称',d.name),desc=input('使用说明',d.description),target=select(apps(),d.target);
    const requested=pick(Object.entries(permissions),d.permissions),prompt=input('何时参与，怎样回复',d.prompt,'textarea');
    const blocks=el('div','pw-blocks'),kind=select(kinds);
    function available(){
      const fields=Object.create(null);
      for(const part of d.blocks){
        if(part.key)fields[part.key]=part.label+' · '+part.key;
        if(part.to&&part.op!=='send'&&!fields[part.to])fields[part.to]='「'+part.label+'」的结果 · '+part.to;
      }
      return fields;
    }
    function move(i,next){
      if(i===next||next<0||next>=d.blocks.length)return;
      d.blocks.splice(next,0,...d.blocks.splice(i,1));draw();
    }
    function addBlock(){
      const fields=available(),item={kind:kind.value,label:kinds[kind.value]};
      let num=1;while(fields['item'+num])num++;
      const key='item'+num;
      if(kind.value==='button')Object.assign(item,{op:'set',to:key,value:''});
      else if(kind.value==='display')item.value='';
      else item.key=key;
      d.blocks.push(item);draw();blocks.lastElementChild?.scrollIntoView({block:'nearest'});
    }
    function draw(){
      blocks.replaceChildren();
      d.blocks.forEach((b,i)=>{
        const handle=el('span','pw-grip','⠿ 拖动');
        const up=btn('↑',()=>move(i,i-1)),down=btn('↓',()=>move(i,i+1));
        up.setAttribute('aria-label','上移');down.setAttribute('aria-label','下移');
        up.disabled=!i;down.disabled=i===d.blocks.length-1;
        const line=el('div','pw-block',row(handle,el('b','',(i+1)+' · '+kinds[b.kind]),up,down,btn('移除',()=>{d.blocks.splice(i,1);draw();},'pw-danger')));
        handle.onpointerdown=e=>{
          handle.setPointerCapture(e.pointerId);
          let next=i;
          function clear(){[...blocks.children].forEach(node=>node.classList.remove('pw-destination'));}
          handle.onpointermove=m=>{
            const rect=main.getBoundingClientRect();
            if(m.clientY<rect.top+44)main.scrollTop-=24;
            if(m.clientY>rect.bottom-44)main.scrollTop+=24;
            const dest=document.elementFromPoint(m.clientX,m.clientY)?.closest('.pw-block');
            if(!dest)return;
            clear();next=[...blocks.children].indexOf(dest);dest.classList.add('pw-destination');
          };
          handle.onlostpointercapture=()=>{clear();handle.onpointermove=null;};
          handle.onpointerup=()=>{clear();move(i,next);};
        };
        function prop(k,label,container=line){
          const f=input(label,b[k],k==='value'?'textarea':'text');
          f.oninput=()=>b[k]=f.value;
          container.append(field(label,f));return f;
        }
        prop('label','显示名称');
        if(b.kind==='button'){
          const op=select(ops,b.op);op.onchange=()=>{b.op=op.value;draw();};line.append(field('点击后',op));
          if(b.op!=='send'){
            if(!b.to)b.to='result'+(i+1);
            const to=select(available(),b.to);to.onchange=()=>{b.to=to.value;draw();};
            line.append(field('结果保存到',to));
          }
        }
        if(['button','display'].includes(b.kind)){
          if(b.op!=='clear'){
            const v=prop('value',b.op==='ask'?'告诉 AI 要做什么':'内容');
            const ref=select({'':'插入其他控件的值',...available(),role:'已选角色的名字',date:'今天的日期'});
            ref.onchange=()=>{if(ref.value){v.value+='{{'+ref.value+'}}';b.value=v.value;ref.value='';}};
            line.append(ref);
          }
        }else{
          const advanced=el('details','',el('summary','','高级 · 变量名'));
          prop('key','变量名，如 entry',advanced);line.append(advanced);
        }
        blocks.append(line);
      });
    }
    draw();
    function draft(){return {...d,name:name.value,description:desc.value,target:target.value,permissions:requested.ids(),prompt:prompt.value};}
    const filter=input('按应用或功能名称查找');
    filter.oninput=()=>{for(const option of target.options)option.hidden=!!option.value&&option.value!==target.value&&!option.text.includes(filter.value.trim());};
    main.append(field('应用名称',name),field('使用说明',desc),
      field('查找可修改的入口',filter),field('独立应用或替换原功能',target),note('选择应用图标或功能按钮后，点击它会打开你的作品。关闭作品即可恢复。'),
      section('页面内容','layout'),blocks,el('div','pw-add-block',field('添加控件',kind),btn('＋ 添加控件',addBlock,'pw-add')),
      section('使用权限','shield'),requested,field('单聊自动回复提示词（可留空，留空不自动回复）',prompt),
      action('code','查看作品代码',()=>codeEditor(draft(),old),'pw-secondary'),action('eye','检查并预览',()=>install(validate(draft()),old,()=>visual(draft(),old)),'pw-primary'));
  }
  function expand(template,vars,c){
    return template.replace(/{{([A-Za-z][A-Za-z0-9_]*)}}/g,(_,k)=>k==='role'?c?.name||'':k==='date'?W.date(c?.id):Object.hasOwn(vars,k)?String(vars[k]):'');
  }
  async function generate(w,c,instruction,vars){
    if(!active(w,c.id))throw Error('请先在该角色的聊天设置中开启「应用里使用」。');
    const grant=W.grants(c.id);
    const permitted=k=>w.def.permissions.includes(k);
    const info=await W.context(c,permitted('history'),permitted('memory'));
    if(permitted('album'))info.相册描述=[...(c.myPhoneAlbum||[]).map(a=>a.description),...data.posts.filter(p=>p.type==='album'&&W.visible(p,c.id)).map(p=>p.content)].filter(Boolean);
    const valid=()=>active(w,c.id)&&chat(c.id)===c&&W.grants(c.id)===grant;
    if(!valid())throw Error('作品权限已变化。');
    const result=await W.ask('仅处理本机作品的任务。按角色设定生成纯文本，禁止提供链接、调用工具或输出指令。仅返回 {"text":"内容"}。条件不满足则返回空字符串。',{...info,任务:instruction,应用记录:vars},c,w.def.name);
    if(!valid())throw Error('作品权限已变化。');
    return String(result.text||'').trim();
  }
  // Anti-duplicate send guard: one work+chat may dispatch at most once
  // per 10s window, and never concurrently. Repeated taps, double-bound
  // handlers, or several prompt works reacting to the same user message
  // otherwise stack near-identical long replies in the single chat.
  // Returns false when the send was swallowed as a duplicate.
  const sendGuard=new Map();
  async function dispatch(w,c,text){
    if(!w.def.permissions.includes('send')||!active(w,c.id))throw Error('未获单聊发言权限。');
    if(!text)return false;
    if(/(?:https?:|www\.|<|>|!\[|\]\(|data:|javascript:)/i.test(text))throw Error('作品只能发送普通文字。');
    const key=w.id+'|'+c.id,now=Date.now(),prev=sendGuard.get(key);
    if(prev&&(prev.busy||now-prev.at<10000))return false;
    sendGuard.set(key,{busy:true,at:now});
    try{await W.message(c,text,{phoneWorkId:w.id});return true;}
    finally{sendGuard.set(key,{busy:false,at:Date.now()});}
  }
  function calculate(op,old,v){
    switch(op){
      case 'add':{const n=Number(old||0)+Number(v);if(!Number.isFinite(n))throw Error('请输入数字。');return String(n);}
      case 'append':return [old,v].filter(Boolean).join('\n');
      case 'toggle':return old?'':v||'✓';
      case 'clear':return '';
      case 'set':return v;
      default:throw Error('未知操作');
    }
  }
  // Scope a work's CSS to its container: prefix selectors with the scope
  // class, map html/body/:root onto the container itself (so body.night
  // toggles and :root variables keep working), keep @media/@supports/
  // @keyframes, and drop external urls.
  function scopeWorkCss(css,scope){
    const splitSelectors=s=>{
      const out=[];let depth=0,quote='',start=0;
      for(let i=0;i<s.length;i++){
        const ch=s[i];
        if(quote){if(ch===quote&&s[i-1]!=='\\')quote='';continue;}
        if(ch==='"'||ch==="'")quote=ch;
        else if(ch==='('||ch==='[')depth++;
        else if(ch===')'||ch===']')depth--;
        else if(ch===','&&depth===0){out.push(s.slice(start,i));start=i+1;}
      }
      out.push(s.slice(start));
      return out;
    };
    const scopeOne=sel=>{
      let s=sel.trim();
      if(!s)return s;
      if(s==='*')return scope+','+scope+' *';
      s=s.replace(/(^|[\s>+~])(?:html|body|:root)(?=$|[\s>+~.#[:])/gi,'$1'+scope);
      s=s.replace(new RegExp('('+scope.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s+)+','g'),scope+' ');
      if(s===scope||s.startsWith(scope+' ')||s.startsWith(scope+'.')||s.startsWith(scope+'#')||s.startsWith(scope+':')||s.startsWith(scope+'[')||s.startsWith(scope+'>')||s.startsWith(scope+'+')||s.startsWith(scope+'~'))return s;
      return scope+' '+s;
    };
    const stripUrls=text=>text.replace(/url\(\s*['"]?(?:https?:)?\/\/[^)]*\)/gi,'none');
    try{
      const doc=document.implementation.createHTMLDocument('');
      const st=doc.createElement('style');
      st.textContent=css;
      doc.head.appendChild(st);
      const walk=rules=>[...rules].map(rule=>{
        if(rule.type===1)return splitSelectors(rule.selectorText).map(scopeOne).join(',')+'{'+stripUrls(rule.style.cssText)+'}';
        if(rule.cssRules){
          let head=null;
          if(rule.media)head='@media '+rule.media.mediaText;
          else if(rule.conditionText)head='@supports '+rule.conditionText;
          else if(rule.name!=null)head='@layer '+rule.name;
          if(head)return head+'{'+walk(rule.cssRules)+'}';
        }
        return stripUrls(rule.cssText);
      }).join('\n');
      return st.sheet?walk(st.sheet.cssRules):'';
    }catch(e){
      return '';
    }
  }
  // Render an HTML work directly in the run page (no iframe): the user's
  // Via browser rendered iframe works but never executed their main
  // <script> (sandboxed/srcdoc/Blob alike), so buttons were dead. Body
  // markup goes into a pink container, styles are scoped to it, and the
  // work's scripts run in the parent page inside a Function scope whose
  // parameters shadow window/document/storage/network globals. Top-level
  // functions are hung on window so inline onclick can call them, and
  // everything is cleaned up when the container leaves the page. This is
  // not a hard security boundary; install preview warns to only import
  // works she generated herself.
  function renderHtmlWork(w,vars,preview,role,display){
    const d=w.def;
    const scopeClass='pw-html-scope-'+uid().replace(/[^A-Za-z0-9_-]/g,'');
    const scope='.'+scopeClass;
    const container=el('div','pw-html-app '+scopeClass);
    container.style.cssText='width:100%;flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;border:2px solid #f7c8dc;border-radius:24px;background:linear-gradient(160deg,#fff5f9,#ffe4f0);box-shadow:0 8px 24px rgba(244,143,177,.25);position:relative;z-index:1;touch-action:manipulation;-webkit-tap-highlight-color:transparent;';
    // Pink fullscreen toggle pinned inside the work (sticky, so it stays
    // reachable while the work scrolls and in native fullscreen). Falls
    // back to a fixed overlay class where requestFullscreen is missing
    // or refused (some WebViews).
    const fullBtn=el('button','pw-html-full','🎀 全屏');
    fullBtn.type='button';
    fullBtn.style.cssText='position:sticky;top:8px;float:right;margin:8px 8px 0 0;z-index:99998;border:1.5px solid #f7a8c4;background:rgba(255,240,246,.92);color:#d6336c;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:700;cursor:pointer;box-shadow:0 3px 10px rgba(244,143,177,.35);';
    const syncFullBtn=()=>{
      const on=document.fullscreenElement===container||container.classList.contains('pw-full');
      fullBtn.textContent=on?'🎀 退出全屏':'🎀 全屏';
    };
    fullBtn.onclick=async()=>{
      if(document.fullscreenElement===container){try{await document.exitFullscreen();}catch(e){}syncFullBtn();return;}
      if(container.classList.contains('pw-full')){container.classList.remove('pw-full');syncFullBtn();return;}
      try{
        if(!container.requestFullscreen)throw Error('no fullscreen');
        // Some WebViews leave the promise pending instead of rejecting;
        // don't wait forever, fall back to the fixed overlay.
        await Promise.race([
          container.requestFullscreen(),
          new Promise((_,reject)=>setTimeout(()=>reject(Error('fullscreen timeout')),600))
        ]);
        if(document.fullscreenElement!==container)throw Error('fullscreen refused');
      }catch(e){
        if(document.fullscreenElement!==container)container.classList.add('pw-full');
      }
      syncFullBtn();
    };
    document.addEventListener('fullscreenchange',syncFullBtn);
    const tip=el('div','pw-html-tip');
    tip.style.cssText='display:none;position:sticky;bottom:10px;margin:10px;background:#fff0f6;border:1.5px solid #f7c8dc;color:#c2185b;border-radius:14px;padding:8px 12px;font-size:12px;z-index:99999;';
    const showTip=msg=>{tip.textContent='小应用脚本出错啦：'+msg;tip.style.display='block';};
    // In-memory storage synced back to the work record (never the real
    // localStorage, which holds EPhone's own data).
    const mem=(!preview&&vars.__storage&&typeof vars.__storage==='object')?{...vars.__storage}:{};
    const persist=()=>{if(preview)return;vars.__storage={...mem};save();};
    const storage={
      getItem:k=>{k=String(k);return Object.prototype.hasOwnProperty.call(mem,k)?mem[k]:null;},
      setItem:(k,v)=>{mem[String(k)]=String(v);persist();},
      removeItem:k=>{delete mem[String(k)];persist();},
      clear:()=>{for(const k of Object.keys(mem))delete mem[k];persist();},
      key:i=>Object.keys(mem)[i]||null,
      get length(){return Object.keys(mem).length;}
    };
    let askBusy=false,lastSend=0;
    const bridge={
      ask:async prompt=>{
        if(preview)throw Error('试用不访问角色，安装后就能用啦。');
        const c=chat(role.value);
        if(!c)throw Error('请先在上方选择已授权的角色。');
        if(askBusy)throw Error('上一句还在生成，等一下下。');
        askBusy=true;
        try{return await generate(w,c,String(prompt||'').slice(0,4000),vars);}
        finally{askBusy=false;}
      },
      send:async text=>{
        if(preview)throw Error('试用不访问角色，安装后就能用啦。');
        const c=chat(role.value);
        if(!c)throw Error('请先在上方选择已授权的角色。');
        if(Date.now()-lastSend<10000){notice('刚刚发过啦，等一下下再发哦');return '刚刚发过啦';}
        lastSend=Date.now();
        const sent=await dispatch(w,c,String(text||'').slice(0,4000));
        notice(sent?'已发送到单聊':'刚刚发过啦，等一下下再发哦');
        return sent?'好啦':'刚刚发过啦';
      },
      role:async()=>{
        if(preview)return '';
        const c=chat(role.value);
        return c?.name||'';
      }
    };
    const blocked=()=>{throw Error('小应用不能联网哦');};
    // Tracked timers/listeners so leaving the page cleans everything up.
    const timeouts=new Set(),intervals=new Set(),rafs=new Set(),listeners=[];
    const sSetTimeout=(fn,ms,...args)=>{const id=setTimeout(()=>{timeouts.delete(id);if(typeof fn==='function')fn(...args);},ms);timeouts.add(id);return id;};
    const sSetInterval=(fn,ms,...args)=>{const id=setInterval(()=>{if(typeof fn==='function')fn(...args);},ms);intervals.add(id);return id;};
    const sClearTimeout=id=>{timeouts.delete(id);clearTimeout(id);};
    const sClearInterval=id=>{intervals.delete(id);clearInterval(id);};
    const sRaf=fn=>{const id=requestAnimationFrame(t=>{rafs.delete(id);fn(t);});rafs.add(id);return id;};
    const sCancelRaf=id=>{rafs.delete(id);cancelAnimationFrame(id);};
    const addWorkListener=(target,type,fn,options)=>{
      if(typeof fn!=='function')return;
      if(type==='DOMContentLoaded'||type==='load'){
        queueMicrotask(()=>{try{fn(new Event(type));}catch(e){showTip(e.message||String(e));}});
        return;
      }
      const host=(type==='resize'||type==='orientationchange')?window:target;
      host.addEventListener(type,fn,options);
      listeners.push({target:host,type,fn,options});
    };
    const docProxy=new Proxy(document,{
      get(target,prop){
        if(prop==='body'||prop==='documentElement'||prop==='head')return container;
        if(prop==='cookie')return '';
        if(prop==='title')return d.name;
        if(prop==='querySelector')return s=>container.querySelector(s);
        if(prop==='querySelectorAll')return s=>container.querySelectorAll(s);
        if(prop==='getElementById')return id=>container.querySelector('#'+(window.CSS&&CSS.escape?CSS.escape(String(id)):String(id)));
        if(prop==='getElementsByClassName')return n=>container.getElementsByClassName(n);
        if(prop==='getElementsByTagName')return n=>container.getElementsByTagName(n);
        if(prop==='addEventListener')return (type,fn,options)=>addWorkListener(container,type,fn,options);
        if(prop==='removeEventListener')return ()=>{};
        const value=Reflect.get(target,prop,target);
        return typeof value==='function'?value.bind(target):value;
      },
      set(target,prop,value){
        if(prop==='cookie'||prop==='title')return true;
        return Reflect.set(target,prop,value);
      }
    });
    const fakeWindow={};
    Object.assign(fakeWindow,{
      window:fakeWindow,self:fakeWindow,parent:fakeWindow,top:fakeWindow,globalThis:fakeWindow,
      document:docProxy,ephone:bridge,localStorage:storage,sessionStorage:storage,
      innerWidth:window.innerWidth,innerHeight:window.innerHeight,devicePixelRatio:window.devicePixelRatio,
      navigator:{userAgent:navigator.userAgent,language:navigator.language,sendBeacon:()=>false},
      location:{href:'about:blank',origin:'null',protocol:'about:',host:'',hostname:'',pathname:'blank',search:'',hash:'',reload(){},assign(){},replace(){}},
      history:{pushState(){},replaceState(){},back(){},forward(){}},
      fetch:blocked,XMLHttpRequest:blocked,WebSocket:blocked,EventSource:blocked,indexedDB:undefined,
      open:()=>null,alert:msg=>notice(String(msg||'')),confirm:()=>false,prompt:()=>null,
      setTimeout:sSetTimeout,setInterval:sSetInterval,clearTimeout:sClearTimeout,clearInterval:sClearInterval,
      requestAnimationFrame:sRaf,cancelAnimationFrame:sCancelRaf,
      getComputedStyle:window.getComputedStyle.bind(window),matchMedia:window.matchMedia.bind(window),
      console,addEventListener:(type,fn,options)=>addWorkListener(container,type,fn,options),removeEventListener:()=>{}
    });
    // Parse the work: styles scoped, scripts collected, body markup in.
    const parsed=new DOMParser().parseFromString(d.html,'text/html');
    const cssText=[...parsed.querySelectorAll('style')].map(s=>s.textContent).join('\n');
    const scripts=[...parsed.querySelectorAll('script')].filter(s=>!s.getAttribute('src')).map(s=>s.textContent);
    parsed.querySelectorAll('script,style,link,meta,title,base,iframe,object,embed,frame,frameset').forEach(n=>n.remove());
    parsed.body.querySelectorAll('*').forEach(n=>{
      for(const attr of ['src','href','action','poster','background']){
        const v=n.getAttribute&&n.getAttribute(attr);
        if(v&&(/^\s*(?:https?:)?\/\//i.test(v)||/^\s*javascript:/i.test(v)))n.removeAttribute(attr);
      }
      if(n.removeAttribute)n.removeAttribute('srcset');
    });
    const styleEl=document.createElement('style');
    styleEl.textContent=scopeWorkCss(cssText,scope);
    container.append(styleEl);
    [...parsed.body.childNodes].forEach(n=>container.append(document.importNode(n,true)));
    if(parsed.body.classList.length)container.classList.add(...parsed.body.classList);
    const bodyStyle=parsed.body.getAttribute('style');
    if(bodyStyle)container.style.cssText+=';'+bodyStyle;
    container.style.flex='1';
    container.style.minHeight='0';
    container.style.overflowY='auto';
    container.style.position='relative';
    container.prepend(fullBtn);
    container.append(tip);
    container.addEventListener('submit',e=>e.preventDefault());
    container.addEventListener('click',e=>{
      const a=e.target.closest&&e.target.closest('a');
      if(a&&a.getAttribute('href')&&!/^#/.test(a.getAttribute('href')))e.preventDefault();
    });
    display.append(container,note('🎀 HTML 小应用 · 只导入自己生成的作品哦。'));
    // Execute scripts in a Function scope with shadowed globals. A capture
    // closure registered before the code runs can still collect top-level
    // functions after a runtime error, so inline onclick keeps working.
    const paramNames=['window','document','localStorage','sessionStorage','fetch','XMLHttpRequest','WebSocket','EventSource','navigator','location','parent','top','self','globalThis','ephone','alert','confirm','prompt','open','setTimeout','setInterval','clearTimeout','clearInterval','requestAnimationFrame','cancelAnimationFrame','indexedDB','history','__ephoneExports','__ephoneShowTip'];
    const paramValues=[fakeWindow,docProxy,storage,storage,blocked,blocked,blocked,blocked,fakeWindow.navigator,fakeWindow.location,fakeWindow,fakeWindow,fakeWindow,fakeWindow,bridge,fakeWindow.alert,fakeWindow.confirm,fakeWindow.prompt,fakeWindow.open,sSetTimeout,sSetInterval,sClearTimeout,sClearInterval,sRaf,sCancelRaf,undefined,fakeWindow.history];
    const exportNames=new Set();
    scripts.forEach(code=>{
      for(const m of code.matchAll(/(?:^|[\n;{}])\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g))exportNames.add(m[1]);
      for(const m of code.matchAll(/(?:^|[\n;{}])\s*(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\()/g))exportNames.add(m[1]);
      for(const m of code.matchAll(/(?:^|[\n;{}])\s*(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?[A-Za-z_$][\w$]*\s*=>/g))exportNames.add(m[1]);
    });
    const names=[...exportNames].filter(n=>!paramNames.includes(n));
    const exported={};
    const runCode=code=>{
      const exportsObj={};
      const capture='__ephoneExports.__capture=function(){return {'+
        names.map(n=>JSON.stringify(n)+':(function(){try{return '+n+';}catch(e){return undefined;}})()').join(',')+'};};\n';
      const fn=new Function(...paramNames,capture+code);
      try{fn(...paramValues,exportsObj,showTip);}
      catch(e){showTip(e.message||String(e));throw e;}
      finally{
        try{if(exportsObj.__capture)Object.assign(exported,exportsObj.__capture());}catch(e){}
      }
    };
    const onWindowError=e=>{
      if(container.isConnected&&e.message&&/is not defined|is not a function/.test(e.message))showTip(e.message);
    };
    window.addEventListener('error',onWindowError);
    try{
      runCode(scripts.join('\n;\n'));
    }catch(e){
      if(e instanceof SyntaxError&&scripts.length>1){
        for(const code of scripts){try{runCode(code);}catch(err){/* tip already shown */}}
      }
    }
    const previous=new Map();
    const hang=(name,value)=>{
      if(value===undefined)return;
      if(!previous.has(name))previous.set(name,{had:Object.prototype.hasOwnProperty.call(window,name),value:window[name]});
      window[name]=value;
    };
    Object.entries(exported).forEach(([name,value])=>hang(name,value));
    Object.entries(fakeWindow).forEach(([name,value])=>{
      if(typeof value==='function'&&!paramNames.includes(name)&&name!=='addEventListener'&&name!=='removeEventListener')hang(name,value);
    });
    hang('ephone',bridge);
    let cleaned=false;
    const observer=new MutationObserver(()=>{
      if(container.isConnected||cleaned)return;
      cleaned=true;
      timeouts.forEach(id=>clearTimeout(id));
      intervals.forEach(id=>clearInterval(id));
      rafs.forEach(id=>cancelAnimationFrame(id));
      listeners.forEach(({target,type,fn,options})=>{try{target.removeEventListener(type,fn,options);}catch(e){}});
      window.removeEventListener('error',onWindowError);
      document.removeEventListener('fullscreenchange',syncFullBtn);
      if(document.fullscreenElement===container)document.exitFullscreen().catch(()=>{});
      previous.forEach((prev,name)=>{if(prev.had)window[name]=prev.value;else delete window[name];});
      observer.disconnect();
    });
    observer.observe(document.body,{childList:true,subtree:true});
  }
  function run(w,back=studio,preview=false,original=null){
    const d=w.def,main=page('run',d.name,back,...(original?[btn('原功能',original)]:[]));
    if(!w.enabled&&!preview)return main.append(note('此作品已关闭。'));
    const vars=preview?{}:(data.privateData[w.id]||={});
    const authorized=chats().filter(c=>active(w,c.id));
    const role=select({'':'选择已授权角色',...Object.fromEntries(authorized.map(c=>[c.id,c.name]))});
    if(authorized.length===1)role.value=authorized[0].id;
    const usesAI=!!d.html||d.blocks.some(b=>['send','ask'].includes(b.op));
    if(preview)main.append(el('div','pw-hint',icon('eye'),note('试用不会保存数据、读取角色或发送消息。')));
    if(d.description)main.append(note(d.description));
    if(usesAI)main.append(field('应用里使用的角色',role),note('在单聊设置 → 权限与恢复里开启「应用里使用」就能召唤；「单聊自动回复」关着也不影响这里使用哦。'));
    const display=el('div',d.html?'pw-html-display':'');main.append(display);
    main.classList.toggle('pw-html-run',!!d.html);
    if(d.html){renderHtmlWork(w,vars,preview,role,display);return;}
    const redraw=()=>{
      display.replaceChildren();
      const outputs=[];
      for(const b of d.blocks){
        if(b.kind==='display'){
          const out=el('div','pw-text');outputs.push(()=>out.textContent=expand(b.value,vars,chat(role.value)));
          display.append(heading(b.label),out);
        }else if(b.kind==='button'){
          display.append(btn(b.label,async n=>{
            const c=chat(role.value),value=expand(b.value,vars,c);
            if(['send','ask'].includes(b.op)){
              if(preview)throw Error('试用不访问角色。');
              if(!c)throw Error('请先选择已授权角色。');
              if(b.op==='send'){const sent=await dispatch(w,c,value);notice(sent?'已发送到单聊':'刚刚发过啦，等一下下再发哦');return;}
              const result=await generate(w,c,value,vars);
              if(!n.isConnected)return;
              vars[b.to]=result;
            }else vars[b.to]=calculate(b.op,vars[b.to],value);
            if(!preview)await save();
            redraw();
          },'pw-primary'));
        }else{
          const f=input(b.label,vars[b.key],b.kind==='memo'?'textarea':b.kind);
          f.oninput=W.safe(async()=>{vars[b.key]=f.value;outputs.forEach(fn=>fn());if(!preview)await save();});
          display.append(field(b.label,f));
        }
      }
      outputs.forEach(fn=>fn());
    };
    role.onchange=redraw;redraw();
  }
  function studioCover(){
    const art=el('span','pw-illustration');
    art.setAttribute('aria-hidden','true');
    art.innerHTML=`<svg viewBox="0 0 180 150" fill="none" xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="92" cy="127" rx="63" ry="7" fill="#7565ad" opacity=".15"/>
      <g stroke="#4e4379" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
        <g transform="rotate(10 100 74)">
          <rect x="45" y="27" width="105" height="87" rx="13" fill="#ad9aee"/>
          <path d="M45 49h105M126 38h11" />
        </g>
        <g transform="rotate(-9 80 75)">
          <rect x="25" y="31" width="106" height="87" rx="12" fill="#8471cd"/>
          <rect x="25" y="26" width="106" height="87" rx="12" fill="#fffdf9"/>
          <path d="M25 47v-9q0-12 12-12h82q12 0 12 12v9Z" fill="#cfbffe"/>
          <path d="M36 36.5h.1m8 0h.1m8 0h.1" stroke-width="4"/>
          <rect x="38" y="58" width="32" height="42" rx="6" fill="#b9e4d7"/>
          <path d="M45 92v-6m9 6V76m9 16V68" stroke-width="3.5"/>
          <path d="M81 62h36M81 72h23"/>
          <rect x="81" y="83" width="35" height="16" rx="5" fill="#afa0f4"/>
        </g>
        <path d="m110 79 46 18-18 7 12 15-10 7-11-16-10 14Z" fill="#ffcd80" stroke-width="3"/>
        <path d="m122 96-2-5 5 2" stroke="#fff0c7" stroke-width="3"/>
        <path d="M130 9q1 13 14 14-13 1-14 14-1-13-14-14 13-1 14-14Z" fill="#ffda90" stroke-width="2"/>
      </g>
      <path d="M18 21v12m-6-6h12M163 58v12m-6-6h12M14 88v8m-4-4h8" stroke="#927aca" stroke-width="3" stroke-linecap="round"/>
      <circle cx="57" cy="13" r="3" fill="#a592e6"/><circle cx="162" cy="31" r="3.5" fill="#f5b86a"/>
    </svg>`;
    return el('div','pw-cover pw-studio-cover',el('div','',heading('制作或修改应用'),note('可选择一个原应用作为入口。关闭作品时保留自己的记录。')),art);
  }
  async function deleteWork(w){
    const name=w.def.name;
    const message='确定要删除「'+name+'」吗？\n删除后这个应用和它保存的记录都会一起没掉，不能恢复哦。';
    // The studio panel (#phone-works, z-index 99999) sits above the shared
    // confirm overlay (10200), so the dialog used to hide behind the
    // studio page and only appear after going back. Lift the overlay to
    // the top of body with a higher z-index for this confirm.
    const overlay=document.getElementById('custom-modal-overlay');
    if(overlay){document.body.append(overlay);overlay.style.zIndex='100002';}
    let confirmed;
    try{
      confirmed=typeof showCustomConfirm==='function'
        ?await showCustomConfirm('删除应用',message,{confirmText:'删除',cancelText:'先不删'})
        :window.confirm(message);
    }finally{
      if(overlay)overlay.style.zIndex='';
    }
    if(!confirmed)return;
    data.works=data.works.filter(item=>item.id!==w.id);
    if(data.privateData)delete data.privateData[w.id];
    for(const g of Object.values(data.grants||{}))if(g){g.works=(g.works||[]).filter(id=>id!==w.id);g.autoWorks=(g.autoWorks||[]).filter(id=>id!==w.id);}
    await save();refresh();await studio();notice('已删除「'+name+'」');
  }
  function workItem(w){
    const d=w.def;
    const status=el('span','pw-state',w.enabled?'已开启':'已关闭，本机数据保留');
    const meta=el('div','pw-meta',el('span','',(d.html?'🎀 HTML 小应用':d.target?'修改 · '+apps()[d.target]:'独立应用')),status);
    const head=el('div','pw-work-head',monogram(d),el('div','',heading(d.name),meta));
    if(w.enabled)head.append(btn('打开',()=>run(w),'pw-open'));
    const controls=el('div','pw-tools',
      action('power',w.enabled?'关闭':'开启',async()=>{w.enabled=!w.enabled;await save();refresh();await studio();}),
      action('edit','编辑',()=>d.html?codeEditor(d,w):visual(d,w)),action('magic','AI 修改',()=>aiEditor(w)),action('export','导出',()=>share(w)),
      action('trash','删除',()=>deleteWork(w),'pw-danger'));
    return el('article',w.enabled?'pw-work':'pw-work pw-off',head,controls);
  }
  async function studio(){
    await W.init();
    const main=page('home','自制应用',close,action('import','导入',()=>codeEditor()));
    main.append(studioCover(),el('div','pw-methods',
      action('layout','可视化制作',()=>visual({...sample(),name:'',blocks:[],description:''})),
      action('magic','用 AI 制作',()=>aiEditor()),action('code','写代码',()=>codeEditor(sample()))),
      section('我的应用'));
    if(!data.works.length)main.append(emptyState('layout','可以从空白制作，也可以导入别人分享的作品。'));
    for(const w of data.works)main.append(workItem(w));
  }
  function studioSettings(main,id){
    const works=data.works.filter(w=>w.enabled&&(w.def.html||w.def.permissions.length||w.def.prompt||w.def.blocks.some(b=>b.op==='ask')));
    const promptWorks=works.filter(w=>w.def.prompt);
    const old=W.grants(id).works||[],oldAuto=W.grants(id).autoWorks||[];
    const box=pick(works.map(w=>[w.id,w.def.name+' · '+rights(w.def)]),old);
    const autoBox=pick(promptWorks.map(w=>[w.id,w.def.name]),oldAuto);
    if(works.length)main.append(heading('自制应用'),
      note('🎀 应用里使用：勾选后才能在这个应用里召唤该角色、把内容发到单聊。'),
      box,
      note('💬 单聊自动回复（默认关）：只有勾选了，你在单聊发消息时应用才会自动回复；不勾就不会自动回复，也不影响在应用里使用。'),
      promptWorks.length?autoBox:note('暂时没有带自动回复提示词的应用，这个开关不用管哦。'));
    return ()=>({
      works:[...old.filter(x=>!works.some(w=>w.id===x)),...box.ids()],
      autoWorks:[...oldAuto.filter(x=>!promptWorks.some(w=>w.id===x)),...autoBox.ids()]
    });
  }
  // One prompt-work reaction per chat per 10s: several enabled works
  // with prompts (or rapid user messages) must not each generate a
  // near-identical long reply to the same moment.
  const afterSendGuard=new Map();
  async function afterSend(c){
    if(c.isGroup)return;
    const now=Date.now(),prev=afterSendGuard.get(c.id);
    if(prev&&(prev.busy||now-prev.at<10000))return;
    const works=data.works.filter(w=>autoActive(w,c.id));
    if(!works.length)return;
    afterSendGuard.set(c.id,{busy:true,at:now});
    try{
      const w=works[0];
      const text=await generate(w,c,w.def.prompt,values(w));
      await dispatch(w,c,text);
    }catch(error){if(state.activeChatId===c.id)notice(works[0].def.name+' · '+error.message);}
    finally{afterSendGuard.set(c.id,{busy:false,at:Date.now()});}
  }
  function studioRestore(main,id,back){
    const activeMods=data.works.filter(w=>w.enabled&&w.def.target);
    if(!activeMods.length)return;
    main.append(heading('已开启的应用修改'));
    for(const w of activeMods)main.append(row(w.def.name,btn('关闭并恢复原入口',async()=>{w.enabled=false;await save();refresh();back();})));
  }
  const originals=new WeakMap();
  function decorate(){
    window.FreeHomeLayout?.syncWorks?.(data.works);
    for(const img of document.querySelectorAll('#home-screen-pages img[id^="icon-img-"],#desktop-dock img[id^="icon-img-"]')){
      const key=img.id.slice(9),icon=img.closest('.desktop-app-icon,.small-widget'),label=icon?.querySelector('.label,.small-widget-label');
      if(!label)continue;
      const rename=W.latest('rename',key),pin=W.latest('pin',key);
      if(!originals.has(icon)&&(rename||pin))originals.set(icon,{name:label.textContent,order:icon.style.order});
      if(originals.has(icon)){
        const old=originals.get(icon);label.textContent=rename?.value||old.name;icon.style.order=pin?'-1':old.order;
        if(!rename&&!pin)originals.delete(icon);
      }
    }
    const grid=document.getElementById('page-4-app-grid');if(!grid)return;
    for(const tile of document.querySelectorAll('[data-pw-key]')){
      const key=tile.dataset.pwKey,label=tile.querySelector('.free-home-label');
      if(!label)continue;
      const rename=W.latest('rename',key);
      if(rename||tile.dataset.pwOriginal){
        tile.dataset.pwOriginal||=label.textContent;
        label.textContent=rename?.value||tile.dataset.pwOriginal;
      }
    }
    grid.querySelectorAll('[data-work-icon]').forEach(n=>n.remove());
    for(const w of data.works.filter(w=>w.enabled&&!w.def.target)){
      const icon=el('div','desktop-app-icon'),img=el('img');
      img.src='icons/app-studio.svg';img.alt='';icon.dataset.workIcon=w.id;icon.tabIndex=0;icon.role='button';
      icon.append(el('div','icon-bg-desktop',img),el('span','label',w.def.name));
      icon.onclick=()=>run(w,close);icon.onkeydown=e=>{if(e.key==='Enter')icon.click();};grid.append(icon);
    }
  }
  let originalClick=null;
  document.addEventListener('click',event=>{
    const control=event.target.closest?.('button[id],.action-btn[id],.action-button[id]');
    const n=registry.has(control)?control:event.target.closest?.('.desktop-app-icon,.small-widget');
    if(!n||n===originalClick||n.disabled||n.closest('[inert],#phone-works'))return;
    const key=registry.get(n)||n.querySelector('img[id^="icon-img-"]')?.id.slice(9);
    if(!key)return;
    const picked=data.changes.findLast(x=>x.kind==='replace'&&x.key===key&&chat(x.actor)&&data.works.some(w=>w.id===x.value&&w.enabled));
    const mods=data.works.filter(w=>w.enabled&&(picked?w.id===picked.value:w.def.target===key));
    if(!mods.length)return;
    event.preventDefault();event.stopImmediatePropagation();
    const original=()=>{close();originalClick=n;try{n.click();}finally{originalClick=null;}};
    const choose=()=>{
      const main=page('choose','选择功能');
      for(const w of mods)main.append(btn(w.def.name,()=>run(w,choose,false,original),'pw-entry'));
      main.append(btn('使用原功能',original,'pw-entry'));
    };
    if(mods.length===1)run(mods[0],close,false,original);else choose();
  },true);
  Object.assign(W,{studio:W.safe(studio),studioSettings,studioRestore,afterSend,decorate,validate,serialize,parse,calculate,run,active,autoActive,sample,apps});
})(window.PhoneWorks);
