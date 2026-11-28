// Both publishing editors accept paragraphs, inline bold and uploaded images. Translate GFM blocks
// into that shared editor format while preserving visible cell values and their source-image order.
const text = content => ({type:'text',content});
const bold = children => [{type:'strong_open'},...children,{type:'strong_close'}];

function tableParagraphs(rows) {
  const [headers,...data] = rows;
  if(!headers)return [];
  const label = cell => cell.map(token=>token.content||'').join('').trim();
  const repeatHeaders = data.length && headers.every(cell=>cell.length && cell.every(token=>['text','strong_open','strong_close'].includes(token.type)) && label(cell));
  const renderRow = (cells, withLabels) => cells.flatMap((cell,i)=>[
    ...(i?[text('；')]:[]), ...(withLabels?[...bold([text(label(headers[i]))]),text('：')]:[]), ...cell,
  ]);
  if(repeatHeaders)return data.map(cells=>renderRow(cells,true));
  return rows.map(cells=>renderRow(cells,false));
}

export function* publishingParagraphs(tokens,unsupported) {
  let table=null, row=null, heading=false;
  const lists=[];
  for(const token of tokens){
    switch(token.type){
      case 'table_open': table=[]; break;
      case 'table_close': yield* tableParagraphs(table); table=null; break;
      case 'tr_open': row=[]; break;
      case 'tr_close': table.push(row); row=null; break;
      case 'thead_open': case 'thead_close': case 'tbody_open': case 'tbody_close':
      case 'th_open': case 'th_close': case 'td_open': case 'td_close':
      case 'paragraph_open': case 'paragraph_close': break;
      case 'heading_open': heading=true; break;
      case 'heading_close': heading=false; break;
      case 'bullet_list_open': lists.push({ordered:false}); break;
      case 'ordered_list_open': lists.push({ordered:true,next:Number(token.attrGet('start')??1)}); break;
      case 'bullet_list_close': case 'ordered_list_close': lists.pop(); break;
      case 'list_item_open': {
        const list=lists.at(-1);list.prefix=list.ordered?`${list.next++}. `:'• ';break;
      }
      case 'list_item_close': lists.at(-1).prefix='';break;
      case 'inline': {
        if(row){row.push(token.children);break;}
        const children=heading?bold(token.children):token.children;
        const list=lists.at(-1);
        if(list?.prefix){yield [text(list.prefix),...children];list.prefix='';}
        else yield children;
        break;
      }
      default:throw unsupported();
    }
  }
}
