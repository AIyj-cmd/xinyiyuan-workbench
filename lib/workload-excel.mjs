import ExcelJS from 'exceljs';
import { workloadDay, workloadRecords } from '../public/workload-records.mjs';

const blue = '2464A3';
const excelDate = iso => new Date(iso+'T00:00:00Z');
const formula = (expression,result) => ({formula:expression,result});

function heading(row,color=blue) {
  row.height=26;
  row.eachCell(cell=>{
    cell.font={bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF'+color}};
    cell.alignment={vertical:'middle',horizontal:'center'};
  });
}

function title(sheet,text,endColumn) {
  sheet.mergeCells(1,1,1,endColumn);
  const cell=sheet.getCell('A1');
  cell.value=text;
  cell.font={name:'Microsoft YaHei',size:16,bold:true,color:{argb:'FF173B60'}};
  cell.alignment={vertical:'middle'};
  sheet.getRow(1).height=34;
}

function monthlySheet(book,data) {
  const sheet=book.addWorksheet('月度工作量',{views:[{state:'frozen',xSplit:2,ySplit:4}]});
  sheet.getColumn(1).width=23;
  sheet.getColumn(2).width=13;
  sheet.getColumn(2).alignment={horizontal:'center',vertical:'middle'};
  const days=Array.from({length:data.length},(_,i)=>workloadDay(data.month,i+1));
  for (let i=0;i<days.length;i++) {
    const col=sheet.getColumn(i+3);
    col.width=10; col.alignment={horizontal:'center',vertical:'middle'};
  }
  title(sheet,data.month+' 我的工作量',8);
  const totalRow=5+data.articles.length;
  sheet.getCell('A2').value='文章月目标（篇）';
  sheet.getCell('B2').value=data.target;
  sheet.mergeCells('C2:D2'); sheet.getCell('C2').value='已完成文章（篇）';
  sheet.getCell('E2').value=formula('B'+totalRow,data.total);
  sheet.mergeCells('F2:G2'); sheet.getCell('F2').value='目标完成率';
  sheet.getCell('H2').value=formula('IF(B2>0,E2/B2,"")',data.target ? data.total/data.target : '');
  sheet.getCell('H2').numFmt='0.0%';
  sheet.getRow(2).height=24;
  sheet.mergeCells('A3:H3');
  sheet.getCell('A3').value=data.source ? '历史来源为《'+data.source.name+'》，含工作台后续登记和更正。' : '来源为工作台发布记录和工作量登记。';
  sheet.getCell('A3').font={color:{argb:'FF586979'},size:10};
  const header=sheet.getRow(4);
  header.values=['工作项','月合计',...days.map(excelDate)];
  for (let i=0;i<days.length;i++) header.getCell(i+3).numFmt='m"月"d"日"';
  heading(header);
  const last=sheet.getColumn(days.length+2).letter;
  function writeItem(item,unit,index) {
    const line=sheet.getRow(index);
    line.values=[item.name+'（'+unit+'）',formula('SUM(C'+index+':'+last+index+')',item.total),...item.values];
    line.height=21;
  }
  data.articles.forEach((item,i)=>writeItem(item,'篇',5+i));
  const total=sheet.getRow(totalRow);
  total.getCell(1).value='文章合计（篇）';
  total.getCell(2).value=data.articles.length ? formula('SUM(B5:B'+(totalRow-1)+')',data.total) : 0;
  for (let i=0;i<days.length;i++) {
    const rows=data.articles.map(r=>r.values[i]);
    const nums=rows.filter(v=>typeof v==='number');
    const cached=nums.length ? nums.reduce((a,b)=>a+b,0) : rows.length && rows.every(v=>v==='/') ? '/' : '';
    const col=sheet.getColumn(i+3).letter, range=col+'5:'+col+(totalRow-1);
    total.getCell(i+3).value=rows.length ? formula('IF(COUNT('+range+'),SUM('+range+'),IF(COUNTIF('+range+',"/")=ROWS('+range+'),"/",""))',cached) : null;
  }
  heading(total,'396F73');
  data.other.forEach((item,i)=>writeItem(item,item.unit ?? '条',totalRow+1+i));
  const reportStart=totalRow+data.other.length+2;
  const reports=sheet.getRow(reportStart);
  reports.values=['GEO 报告','完成状态','开始日期','结束日期'];
  heading(reports);
  const reportRows=[...data.weeks.map((w,i)=>['第 '+(i+1)+' 周周报',w.done,w.start,w.end]),['GEO 月报',data.monthlyReport,1,data.length]];
  reportRows.forEach(([name,done,start,end],i)=>{
    const row=sheet.getRow(reportStart+1+i);
    row.values=[name,done?'已完成':'未登记',excelDate(workloadDay(data.month,start)),excelDate(workloadDay(data.month,end))];
    row.getCell(3).numFmt=row.getCell(4).numFmt='m/d';
    row.height=20;
  });
}

function detailSheet(book,data,filters) {
  const sheet=book.addWorksheet('记录明细',{views:[{state:'frozen',ySplit:4}]});
  [20,27,17,14].forEach((width,i)=>{
    const col=sheet.getColumn(i+1);
    col.width=width;
    col.alignment=i===1 ? {horizontal:'left',indent:1,vertical:'middle'} : {horizontal:'center',vertical:'middle'};
  });
  const rows=workloadRecords(data,filters);
  title(sheet,data.month+' 工作量记录',4);
  sheet.mergeCells('A2:D2');
  const selected=[...data.articles,...data.other].find(r=>r.id===filters.channel);
  sheet.getCell('A2').value=(selected?.name || '全部工作项')+' · '+(filters.from || data.month+'-01')+' 至 '+(filters.to || workloadDay(data.month,data.length));
  const bottom=Math.max(5,4+rows.length);
  const amount=unit=>formula('SUMIF(D5:D'+bottom+',"'+unit+'",C5:C'+bottom+')',
    rows.reduce((n,r)=>n+(r.unit===unit && typeof r.quantity==='number' ? r.quantity : 0),0));
  sheet.getRow(3).values=['发布文章（篇）',amount('篇'),'其他合计（条）',amount('条')];
  sheet.getCell('B3').alignment={horizontal:'center'};
  sheet.getRow(4).values=['工作日期','工作项','数量','单位'];
  heading(sheet.getRow(4));
  rows.forEach((record,i)=>{
    const row=sheet.getRow(i+5);
    row.values=[excelDate(record.day),record.name,record.quantity,record.unit];
    row.getCell(1).numFmt='yyyy-mm-dd'; row.height=20;
  });
  sheet.autoFilter='A4:D'+(4+rows.length);
}

export async function workloadExcel(data,scope,filters={}) {
  const book=new ExcelJS.Workbook();
  book.creator='新亦源 GEO 工作台';
  book.calcProperties.fullCalcOnLoad=true;
  if (scope==='month') monthlySheet(book,data);
  detailSheet(book,data,scope==='month'?{}:filters);
  return book.xlsx.writeBuffer();
}
