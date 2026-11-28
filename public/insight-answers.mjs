const pageSize=6;
const qLabel=id=>'Q'+String(id).padStart(2,'0');

export function mountInsightAnswers(host,week,{api,escape}) {
  host.innerHTML='<details class="ia-archive"><summary><span class="ia-title">平台报告与逐题原答</span></summary>'+
    '<div class="ia-body"><p class="ia-notice" role="status"></p><div data-ia-directory></div>'+
    '<div data-ia-platform></div><div data-ia-answer></div></div></details>';
  const panel=host.firstElementChild,notice=host.querySelector('[role=status]');
  const directory=host.querySelector('[data-ia-directory]'),platformBox=host.querySelector('[data-ia-platform]'),answerBox=host.querySelector('[data-ia-answer]');
  const url=(platform,id)=>'monitor/weekly/answers?'+new URLSearchParams({week:week.start,...(platform&&{platform}),...(id&&{id})});
  const link=(href,label)=>href?'<a class="text-link" href="'+escape(href)+'" target="_blank" rel="noopener noreferrer">'+escape(label)+' ↗</a>':'';
  const requests=new Map();
  let catalog=[],sequence=0,platformData,idSelected='',search='',page=0;
  function query(platform,id) {
    const path=url(platform,id);
    if(!requests.has(path))requests.set(path,api(path).catch(err=>{requests.delete(path);throw err;}));
    return requests.get(path);
  }
  function fail(error,retry){
    notice.replaceChildren(document.createTextNode(error.message+' '));
    const button=document.createElement('button');
    button.type='button';button.className='text-button';button.textContent='重新读取';button.onclick=retry;notice.append(button);
  }
  function list() {
    const holder=platformBox.querySelector('[data-ia-list]');
    const filtered=platformData.answers.filter(a=>(qLabel(a.id)+' '+a.question+' '+a.kind+' '+a.result).toLocaleLowerCase().includes(search.toLocaleLowerCase()));
    const totalPages=Math.ceil(filtered.length/pageSize);
    page=Math.max(0,Math.min(page,totalPages-1));
    const onPage=filtered.slice(page*pageSize,(page+1)*pageSize);
    holder.innerHTML='<p class="ia-muted" role="status">'+(filtered.length?'找到 '+filtered.length+' 条原答'+(totalPages>1?' · 第 '+(page+1)+' / '+totalPages+' 页':''):'没有匹配的原答。')+'</p>'+
      '<ul class="ia-questions">'+onPage.map(q=>'<li><button type="button" data-ia-id="'+q.id+'"><span>'+qLabel(q.id)+'</span>'+escape(q.question)+'</button>'+
        (q.result?'<small>'+escape(q.result)+'</small>':'')+'</li>').join('')+'</ul>'+
      (totalPages>1?'<div class="ia-pages"><button class="btn secondary" type="button" data-ia-page="-1"'+(page===0?' disabled':'')+'>上一页</button>'+
        '<button class="btn secondary" type="button" data-ia-page="1"'+(page+1>=totalPages?' disabled':'')+'>下一页</button></div>':'');
  }
  function renderPlatform() {
    const {platform,answers,actions}=platformData;
    const metadata=[['采集方式',platform.method],['模型 / 模式',platform.model],['原报样本',platform.samples],
      ['采集时间',platform.sampledAt],['回答含原题外前提',platform.premiseText]].filter(([,value])=>value);
    platformBox.innerHTML='<div class="ia-platform-head"><h3>'+escape(platform.name)+'</h3><div>'+link(platform.reportUrl,'打开平台报告')+
      link(platform.rawUrl,'打开整份原文')+'</div></div><dl class="ia-metadata">'+metadata.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+escape(value)+'</dd></div>').join('')+'</dl>'+
      (actions.length?'<details class="ia-actions"><summary>该平台的原报优化项（'+actions.length+'）</summary><ul>'+actions.map(a=>'<li><strong>'+escape([a.priority,a.title].filter(Boolean).join(' · '))+'</strong> '+
        escape(a.instruction)+' '+a.questions.map(q=>'<button type="button" class="text-button" data-ia-id="'+q+'">'+qLabel(q)+'</button>').join(' ')+'</li>').join('')+'</ul></details>':'')+
      (answers.length?'<label class="ia-query">查找本平台原答<input type="search" data-ia-search placeholder="输入题号、题目或记录结果"></label><div data-ia-list></div>':'<p>此平台暂无可读取的逐题原答。</p>');
    if(answers.length) {
      platformBox.querySelector('[data-ia-search]').oninput=event=>{search=event.target.value.trim();page=0;list();};
      list();
    }
  }
  async function loadCatalog() {
    if(catalog.length)return catalog;
    const result=await query();
    catalog=result.platforms;
    if(!host.isConnected)return catalog;
    if(catalog.length && !directory.children.length) {
      directory.innerHTML='<label class="ia-select">查看平台<select aria-label="原答所属平台">'+catalog.map(p=>'<option value="'+escape(p.id)+'">'+escape(p.name)+'</option>').join('')+'</select></label>';
      directory.querySelector('select').onchange=e=>{void openPlatform(e.target.value);};
    }
    return catalog;
  }
  async function openPlatform(requested,question) {
    const ticket=++sequence;
    panel.open=true;answerBox.replaceChildren();platformBox.replaceChildren();notice.textContent='正在读取平台档案…';
    try {
      const entries=await loadCatalog();
      if(ticket!==sequence || !host.isConnected)return;
      if(!entries.length){notice.textContent='这周没有可读取的原始平台附件。';return;}
      const chosen=requested||entries[0].id;
      if(!entries.some(p=>p.id===chosen)){notice.textContent='这周没有该平台的原始附件。';return;}
      idSelected=chosen; directory.querySelector('select').value=chosen;
      const result=await query(chosen);
      if(ticket!==sequence || !host.isConnected)return;
      platformData=result;page=0;search='';notice.textContent='';
      renderPlatform();
      if(question) {
        const match=result.answers.find(a=>a.question===question);
        if(match){
          page=Math.floor(result.answers.indexOf(match)/pageSize);list();await openAnswer(match.id);
        } else {
          notice.textContent='该平台档案中没有与所选问句逐字一致的原答。';notice.scrollIntoView({block:'center'});
        }
      }
    }catch(error){if(ticket===sequence && host.isConnected)fail(error,()=>openPlatform(requested,question));}
  }
  async function openAnswer(id){
    const ticket=++sequence,platform=idSelected;
    answerBox.replaceChildren();notice.textContent='正在读取原答…';
    try{
      const {answer:a}=await query(platform,id);
      if(ticket!==sequence || !host.isConnected)return;
      const description=[platformData.platform.name,a.time,a.kind,a.result].filter(Boolean).join(' · ');
      const links=a.sources.length?'<details class="ia-sources"><summary>本题可见来源（'+a.sources.length+' 个链接）</summary><ul>'+a.sources.map(s=>'<li>'+link(s.url,s.title)+'</li>').join('')+'</ul></details>':
        '<p class="ia-muted">'+(a.hasSourceIndex?'平台来源清单中没有关联此题的链接。':'这份档案没有可核对的逐题来源清单。')+'</p>';
      const verification=a.verification?'<p class="ia-verification"><strong>'+escape(a.verification.item)+'</strong> '+escape(a.verification.assessment)+'</p>':'';
      answerBox.innerHTML='<article class="ia-answer"><h4 tabindex="-1">'+qLabel(a.id)+' '+escape(a.question)+'</h4><p class="ia-muted">'+escape(description)+'</p>'+
        verification+'<pre>'+escape(a.body||'这份档案中没有保存回答正文。')+'</pre>'+links+
        '<div class="ia-links">'+link(a.rawUrl,'在原文件定位此题')+link(a.session,'打开原会话')+'</div></article>';
      notice.textContent='';
      answerBox.querySelector('h4').focus({preventScroll:true});answerBox.scrollIntoView({block:'start'});
    }catch(error){if(ticket===sequence && host.isConnected)fail(error,()=>openAnswer(id));}
  }
  platformBox.onclick=event=>{
    const id=event.target.closest('[data-ia-id]');
    if(id){void openAnswer(Number(id.dataset.iaId));return;}
    const nav=event.target.closest('[data-ia-page]');
    if(nav){
      const before=nav.dataset.iaPage;
      page+=Number(before);list();
      const buttons=[...platformBox.querySelectorAll('[data-ia-page]:not([disabled])')];
      (buttons.find(b=>b.dataset.iaPage===before)||buttons[0])?.focus();
    }
  };
  let started=false;
  panel.ontoggle=()=>{if(panel.open && !started){started=true;void openPlatform();}};
  return {openQuestion(platformId,questionText){started=true;panel.open=true;return openPlatform(platformId,questionText);}};
}
