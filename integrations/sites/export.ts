// Owner-private export bytes. No formulas, macros, links, external requests or storage.
const utf8=(s:string)=>new TextEncoder().encode(s);
function safe(s:string){return /^[\s\uFEFF]*[=+\-@]/u.test(s)||/^[\t\r\n]/.test(s)?"'"+s:s;}
const csvCell=(v:string)=>'"'+safe(v).replace(/"/g,'""')+'"';
export function csvBytes(rows:string[][]){return utf8('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n');}
const xml=(v:string)=>v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function crc(bytes:Uint8Array){let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function concat(parts:Uint8Array[]){const a=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){a.set(p,i);i+=p.length;}return a;}
function zip(files:Record<string,string>){
  const local:Uint8Array[]=[],central:Uint8Array[]=[];let offset=0;
  for(const [name,body] of Object.entries(files)){
    const n=utf8(name),b=utf8(body),c=crc(b),h=new Uint8Array(30),d=new DataView(h.buffer);
    d.setUint32(0,0x04034b50,true);d.setUint16(4,20,true);d.setUint32(14,c,true);d.setUint32(18,b.length,true);d.setUint32(22,b.length,true);d.setUint16(26,n.length,true);
    const ch=new Uint8Array(46),v=new DataView(ch.buffer);
    v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint32(16,c,true);v.setUint32(20,b.length,true);v.setUint32(24,b.length,true);v.setUint16(28,n.length,true);v.setUint32(42,offset,true);
    local.push(h,n,b);central.push(ch,n);offset+=h.length+n.length+b.length;
  }
  const directory=concat(central),end=new Uint8Array(22),e=new DataView(end.buffer);
  e.setUint32(0,0x06054b50,true);e.setUint16(8,Object.keys(files).length,true);e.setUint16(10,Object.keys(files).length,true);e.setUint32(12,directory.length,true);e.setUint32(16,offset,true);
  return concat([...local,directory,end]);
}
export function xlsxBytes(rows:string[][]){
  if(rows.length>501||rows.some(r=>r.length>26))throw Error('Export exceeds bounds');
  // Currency columns are decimal numeric cells (at most 14 significant digits);
  // all IDs and descriptive data remain explicit inline strings, never formulas.
  const data=rows.map((r,i)=>'<row r="'+(i+1)+'">'+r.map((v,j)=>{const address=String.fromCharCode(65+j)+(i+1);if(i>0&&j>=6&&j<=8&&/^\d{1,12}(\.\d{1,2})?$/.test(v))return '<c r="'+address+'" t="n"><v>'+v+'</v></c>';return '<c r="'+address+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>';}).join('')+'</row>').join('');
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main',rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships',pkg='http://schemas.openxmlformats.org/package/2006/relationships';
  return zip({
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':'<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="Expenses" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':'<worksheet xmlns="'+ns+'"><sheetData>'+data+'</sheetData></worksheet>'
  });
}
