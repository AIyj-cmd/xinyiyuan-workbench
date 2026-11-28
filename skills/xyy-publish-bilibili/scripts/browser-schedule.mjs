import {editor} from './editor.mjs';

export async function configureRelease(page,scheduledAt) {
  if(scheduledAt && !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(scheduledAt))
    throw new Error('B 站定时时间须为北京时间 YYYY-MM-DDTHH:mm。');
  const result=await editor(page,async(d,at)=>{
    const tick=()=>new Promise(resolve=>setTimeout(resolve,60));
    const sw=[...d.querySelectorAll('input.vui_switch-input')].find(x=>x.closest('.form-item-control')?.textContent.includes('北京时间'));
    if(!sw)return '未识别 B 站的定时发布控件。';
    if(sw.checked!==Boolean(at)){
      if(!sw.checkVisibility())d.querySelector('.settings-button')?.click();
      sw.parentElement.click();await tick();
    }
    if(sw.checked!==Boolean(at))return 'B 站定时开关未按委托设置。';
    if(!at)return '';
    const [date,time]=at.split('T'),[year,month,day]=date.split('-').map(Number),[hour,minute]=time.split(':');
    const picker=d.querySelector('.date-picker-wrapper');
    if(!picker)return '未发现 B 站日期控件。';
    picker.querySelector('.date-input').click();await tick();
    const [y,m]=picker.querySelector('.current-month')?.textContent.match(/\d+/g)?.map(Number)||[];
    const monthDelta=(year-y)*12+month-m;
    if(monthDelta!==0&&monthDelta!==1)return '日期超出 B 站当前可选范围。';
    const dayCell=[...picker.querySelectorAll('.date-cell:not(.disabled)')].find(x=>
      Number(x.textContent)===day && x.classList.contains('other-month')===Boolean(monthDelta));
    if(!dayCell)return 'B 站未开放指定日期。';
    dayCell.click();await tick();
    const panel=d.querySelector('.time-picker-wrapper');
    panel.querySelector('.time-input').click();await tick();
    for(const [i,value] of [hour,minute].entries()){
      const col=panel.querySelectorAll('.time-column')[i];
      const cell=[...col.querySelectorAll('.time-item:not(.disabled)')].find(x=>x.textContent.trim()===value);
      if(!cell)return 'B 站未开放指定时刻。';
      cell.click();await tick();
    }
    panel.querySelector('.confirm-button').click();await tick();
    const selectedDate=picker.querySelector('.date-input-text')?.textContent.trim();
    const selectedTime=panel.querySelector('.time-input-text')?.textContent.trim();
    return selectedDate===date && selectedTime===time?'':'B 站表单显示的定时时刻与委托不一致。';
  },scheduledAt||null);
  if(result!== '')throw new Error(result||'B 站专栏的发布设置未就绪。');
}
