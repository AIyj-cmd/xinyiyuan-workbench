const versionTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const eventNames={baseline:'首次留档',edit:'保存题单',shared:'通用题单更新',follow:'恢复跟随通用题单'};
const modeNames={shared:'通用题单',override:'平台专用',follow:'跟随通用',schedule:'排期专用'};

function versionRow(version,escape) {
  const {changes}=version;
  const list=items=>'<ol>'+items.map(q=>'<li>'+escape(q)+'</li>').join('')+'</ol>';
  const diff=version.event==='baseline'?'<p>这是该题单的首份留档，更早的修改记录未知。</p>':
    (changes.reason?'<p>调整原因：'+escape(changes.reason)+'</p>':'')+
    (changes.rewrites.length?'<p>已登记改写</p>'+list(changes.rewrites.map(r=>r.from+' → '+r.to)):'')+
    (changes.added.length?'<p>新增</p>'+list(changes.added):'')+
    (changes.removed.length?'<p>移除</p>'+list(changes.removed):'')+
    (changes.orderChanged?'<p>已调整题目顺序。</p>':'');
  return '<details><summary>'+versionTime.format(version.at)+' · '+eventNames[version.event]+' · '+modeNames[version.mode]+' · '+version.questions.length+' 题</summary>'+
    diff+'<details><summary>完整题单</summary>'+list(version.questions)+'</details></details>';
}

export function mountQuestionHistory(panel,{api,escape,schedules}) {
  const source=panel.querySelector('select');
  const entries=panel.querySelector('[data-version-rows]');
  const status=panel.querySelector('[role="status"]');
  const more=panel.querySelector('button');
  let scope,sequence=0,cursor=null;
  async function read(append=false) {
    const token=++sequence, id=source.value;
    if(!append){entries.replaceChildren();cursor=null;}
    more.hidden=true;
    status.textContent='正在读取题单历史…';
    try{
      const result=await api('monitor/questions/history?'+new URLSearchParams({scope:id,...(append&&{before:cursor})}));
      if(token!==sequence||!panel.isConnected)return;
      entries.insertAdjacentHTML('beforeend',result.versions.map(v=>versionRow(v,escape)).join(''));
      status.textContent=entries.childElementCount?'':'尚无题单历史。';
      cursor=result.nextBefore;
      more.textContent='查看更早版本';
      more.hidden=cursor===null;
    }catch(error){
      if(token!==sequence||!panel.isConnected)return;
      status.textContent=error.message;
      more.textContent='重试';
      more.hidden=false;
    }
  }
  source.onchange=()=>read();
  more.onclick=()=>read(cursor!==null);
  panel.ontoggle=()=>{if(panel.open)read();};
  return function selectScope(id) {
    if(id!==scope){
      scope=id;
      const related=schedules.filter(s=>s.executor==='codex'&&(id==='shared'||s.platforms.includes(id)));
      source.innerHTML='<option value="'+escape(id)+'">当前题单</option>'+related.map(s=>
        '<option value="'+escape('schedule:'+s.id)+'">排期 · '+escape(s.name)+'</option>').join('');
      source.closest('label').hidden=!related.length;
    }
    if(panel.open)read();
  };
}
