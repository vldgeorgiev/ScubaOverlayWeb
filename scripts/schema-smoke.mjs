// Focused checks for src/template-schema.ts. Run with: node scripts/schema-smoke.mjs
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const rootDir=fileURLToPath(new URL('..',import.meta.url));
const server=await createServer({root:rootDir,logLevel:'error',server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
let failures=0;
const results=[];
const test=async(name,fn)=>{
  try{await fn();results.push('ok   '+name);}
  catch(error){failures++;results.push('FAIL '+name+'\n     '+String(error?.stack??error).split('\n').slice(0,6).join('\n     '));}
};

try{
  const schema=await server.ssrLoadModule('/src/template-schema.ts');
  const {parseTemplate}=await server.ssrLoadModule('/src/template.ts');
  const {validateSource,completeSource,referenceEntries,insertSnippet,dataFields}=schema;
  const errors=(text,lang='en')=>validateSource(text,lang).filter(d=>d.severity==='error');
  const warnings=(text,lang='en')=>validateSource(text,lang).filter(d=>d.severity==='warning');
  const apply=(text,change)=>text.slice(0,change.from)+change.insert+text.slice(change.to);
  const at=(text,marker)=>{const i=text.indexOf(marker);assert.ok(i>=0,'marker '+marker);return i;};
  const lineCol=(text,offset)=>{const before=text.slice(0,offset).split('\n');return [before.length,before.at(-1).length+1];};
  const base='width: 400\nheight: 300\nitems:\n  - type: data\n    field: depth\n    label: "DEPTH"\n    label_position: { x: 10, y: 10 }\n    data_position: { x: 10, y: 40 }\n';

  const templateDir=rootDir+'src/templates/';
  const builtins=(await readdir(templateDir)).filter(name=>name.endsWith('.yaml')).sort();

  await test('seven built-ins validate without errors or warnings in both languages',async()=>{
    assert.equal(builtins.length,7);
    for(const name of builtins){
      const text=await readFile(templateDir+name,'utf8');
      for(const lang of ['en','bg']){
        const found=validateSource(text,lang);
        assert.deepEqual(found,[],name+' '+lang+': '+JSON.stringify(found));
      }
      parseTemplate(text,name);
    }
  });

  await test('clean minimal template has no diagnostics',()=>{
    assert.deepEqual(validateSource(base,'en'),[]);
  });

  await test('YAML syntax errors are reported with positions and do not throw',()=>{
    const text='width: 400\nheight: [300\nitems:\n';
    const found=errors(text);
    assert.ok(found.length>0);
    for(const d of found){assert.ok(d.from>=0&&d.to<=text.length&&d.from<=d.to);}
    assert.match(found[0].message,/YAML/);
    for(const broken of ['',':','- -\n  - :','{','"unterminated','items:\n  - type: data\n    field: [','\t- x',base.slice(0,57)]){
      assert.ok(Array.isArray(validateSource(broken,'en')));
      assert.ok(completeSource(broken,broken.length,'en')===null||typeof completeSource(broken,broken.length,'en')==='object');
      insertSnippet(broken,broken.length,'- type: text\n  text: x');
    }
  });

  await test('duplicate keys and aliases are errors like the generator',()=>{
    assert.ok(errors('width: 400\nwidth: 500\nheight: 300\ngraph: {width: 100}\n').length>0);
    const alias='width: 400\nheight: 300\ndefault_label_font: &f { size: 20 }\ndefault_data_font: *f\ngraph: {width: 100}\n';
    const found=errors(alias);
    assert.ok(found.some(d=>/alias/i.test(d.message)));
    assert.equal(alias.slice(found.find(d=>/alias/i.test(d.message)).from).slice(0,2),'*f');
    assert.throws(()=>parseTemplate(alias,'x'));
  });

  await test('size limit is 256 KB in bytes',()=>{
    const big=base+'# '+'é'.repeat(130_000)+'\n';
    assert.ok(new TextEncoder().encode(big).length>256_000&&big.length<256_000);
    assert.match(errors(big)[0].message,/256 KB/);
  });

  await test('missing required width reports an error on the first line',()=>{
    const text='height: 300\ngraph:\n  width: 100\n';
    const found=errors(text);
    assert.equal(found.length,1);
    assert.match(found[0].message,/width/);
    assert.deepEqual([found[0].from,found[0].to],[0,11]);
    assert.throws(()=>parseTemplate(text,'x'));
  });

  await test('generator rules match: frame size, item type, item limit, empty template',()=>{
    for(const text of [
      base.replace('width: 400','width: 400.5'),
      base.replace('height: 300','height: 1'),
      base.replace('height: 300','height: "300"'),
      base.replace('type: data','type: image'),
      'width: 100\nheight: 100\n',
      'width: 100\nheight: 100\nitems: []\ngraph: {}\n',
      'width: 100\nheight: 100\nitems:\n'+'  - {type: text, text: a, position: {x: 1, y: 1}}\n'.repeat(151),
      'width: 100\nheight: 100\nitems:\n  - just text\n',
    ]){
      assert.ok(errors(text).length>0,text.slice(0,80));
      assert.throws(()=>parseTemplate(text,'x'),text.slice(0,80));
    }
  });

  await test('wrong-type value is located at the value node with line and column',()=>{
    const text=base.replace('label: "DEPTH"','label: "DEPTH"\n    label_font: { size: big }');
    const found=errors(text);
    assert.equal(found.length,1);
    assert.equal(text.slice(found[0].from,found[0].to),'big');
    assert.deepEqual(lineCol(text,found[0].from),[7,25]);
    assert.match(found[0].message,/size must be a number/);
    assert.match(errors(text,'bg')[0].message,/size трябва да е число/);
  });

  await test('malformed and unquoted colors are errors, valid CSS colors pass',()=>{
    const bad=base+'background_color: "#12345"\n';
    const found=errors(bad);
    assert.equal(found.length,1);
    assert.equal(bad.slice(found[0].from,found[0].to),'"#12345"');
    assert.match(found[0].message,/color/);
    const unquoted=base+'background_color: #ffffff\n';
    assert.match(errors(unquoted)[0].message,/Quote hex colors/);
    for(const good of ['"#fff"','"#00FF00AA"','red','"rgb(0 128 255 / 50%)"','"hsl(120, 50%, 50%)"']){
      assert.deepEqual(errors(base+'background_color: '+good+'\n'),[],good);
    }
  });

  await test('invalid sizes and enum values are errors with value ranges',()=>{
    const font=errors(base+'default_data_font: { size: 400 }\n');
    assert.match(font[0].message,/size must be from 6 to 180/);
    const graph='width: 800\nheight: 300\ngraph:\n  line: { thickness: 0 }\n  axes:\n    time_axis: { tick_format: hours }\n  deco_ceiling: { style: dotted, show: yes }\n';
    const found=errors(graph);
    assert.equal(found.length,4,JSON.stringify(found));
    assert.ok(found.some(d=>/thickness must be from 1 to 16/.test(d.message)));
    assert.ok(found.some(d=>/tick_format must be one of: mm:ss, mm, seconds/.test(d.message)));
    assert.ok(found.some(d=>/style must be one of: filled, line, both/.test(d.message)));
    assert.ok(found.some(d=>/show must be true or false/.test(d.message)));
    assert.match(errors(base+'units: { depth: yards }\n')[0].message,/m, ft/);
    assert.match(errors(base.replace('field: depth','field: depth\n    precision: 9'))[0].message,/0 to 8/);
  });

  await test('unknown keys and fields warn, extensions and comments are preserved',()=>{
    const text=base.replace('field: depth','field: dept\n    colour: red').replace('width: 400','width: 400 # frame\nx-author: me\nfavourite: 1');
    assert.deepEqual(errors(text),[]);
    const found=warnings(text);
    assert.equal(found.length,3,JSON.stringify(found));
    assert.equal(text.slice(found[0].from,found[0].to),'favourite');
    assert.match(found[0].message,/Unknown property favourite/);
    assert.match(found[1].message,/Unknown field dept/);
    assert.equal(text.slice(found[2].from,found[2].to),'colour');
    assert.match(warnings(text,'bg')[0].message,/Непознато свойство/);
    parseTemplate(text,'x');
  });

  await test('warning-only templates stay renderable: out of bounds, misplaced keys, compute formats',()=>{
    const text=base.replace('data_position: { x: 10, y: 40 }','data_position: { x: 900, y: -4 }\n    text: "x"')
      +'  - type: data\n    compute: "{fractionO2:3q} {pressure[7]}"\n    data_position: { x: 1, y: 1 }\n    fahrenheit_precision: 0\n'
      +'graph:\n  width: 100\n';
    assert.deepEqual(errors(text),[]);
    const messages=warnings(text).map(d=>d.message).join('\n');
    for(const pattern of [/x 900 is outside the 400 px frame/,/y below 0/,/text is not used by data items/,/Format 3q is ignored/,/pressure\[7\] is rarely reported/,/fahrenheit_precision only applies/,/graph is ignored/]){
      assert.match(messages,pattern);
    }
    parseTemplate(text,'x');
  });

  await test('profile graph checks frame bounds',()=>{
    const text='width: 800\nheight: 300\ngraph:\n  position: { x: 50, y: 40 }\n  width: 780\n  height: 900\n';
    const found=validateSource(text,'en');
    assert.ok(found.some(d=>d.severity==='warning'&&/graph extends/.test(d.message)));
    assert.ok(found.some(d=>d.severity==='error'&&/height must be from 1 to 300/.test(d.message)));
  });

  await test('background image validation uses the shared rules',()=>{
    assert.deepEqual(errors(base+'background_image: "templates/shearwater-perdix.png"\n'),[]);
    assert.deepEqual(errors(base+'background_image: "https://example.com/a.png"\n'),[]);
    assert.match(errors(base+'background_image: "http://example.com/a.png"\n')[0].message,/HTTPS/);
    assert.match(errors(base+'background_image: "https://u:p@example.com/a.png"\n')[0].message,/HTTPS/);
  });

  await test('diagnostics never throw and stay inside the text for truncated built-ins',async()=>{
    const text=await readFile(templateDir+'profile-full.yaml','utf8');
    for(let end=0;end<text.length;end+=37){
      const part=text.slice(0,end);
      for(const d of validateSource(part,'bg')){assert.ok(d.from>=0&&d.from<=d.to&&d.to<=part.length);}
    }
  });

  await test('root key completion respects indentation and skips present keys',()=>{
    const text=base+'back';
    const result=completeSource(text,text.length,'en');
    assert.equal(result.from,text.length-4);
    assert.equal(result.to,text.length);
    const labels=result.options.map(o=>o.label);
    assert.ok(labels.includes('background_color'));
    assert.ok(!labels.includes('width')&&!labels.includes('items'));
    assert.equal(result.options.find(o=>o.label==='graph').apply,'graph:\n  ');
    assert.equal(result.options.find(o=>o.label==='units').apply,'units:\n  ');
  });

  await test('item key completion knows the item type and avoids duplicates',()=>{
    const text=base+'    ';
    const result=completeSource(text,text.length,'en');
    const labels=result.options.map(o=>o.label);
    assert.ok(labels.includes('precision')&&labels.includes('unit')&&labels.includes('compute'));
    assert.ok(!labels.includes('field')&&!labels.includes('label')&&!labels.includes('type'));
    assert.ok(!labels.includes('position')&&!labels.includes('text'));
    assert.equal(result.options.find(o=>o.label==='label_font').apply,'label_font: { name: Arial, size: 26, color: "#FFFFFF" }');
    const textItem='width: 100\nheight: 100\nitems:\n- type: text\n  ';
    const textLabels=completeSource(textItem,textItem.length,'en').options.map(o=>o.label);
    assert.deepEqual(textLabels.sort(),['font','position','text']);
    for(const [kind,keys] of [
      ['line',['color','end','start','thickness']],
      ['square',['color','fill_color','position','size','thickness']],
    ]){
      const shape=textItem.replace('type: text','type: '+kind);
      assert.deepEqual(completeSource(shape,shape.length,'en').options.map(o=>o.label).sort(),keys);
    }
  });

  await test('nested graph completion and flow mapping keys',()=>{
    const text='width: 800\nheight: 300\ngraph:\n  axes:\n    time_axis:\n      tick_c';
    const result=completeSource(text,text.length,'en');
    assert.ok(result.options.some(o=>o.label==='tick_color'));
    assert.ok(result.options.some(o=>o.label==='tick_format'));
    assert.ok(!result.options.some(o=>o.label==='show_grid'));
    const flow='width: 800\nheight: 300\nitems:\n  - type: text\n    position: { x: 1, }';
    const pos=flow.length-2;
    const flowResult=completeSource(flow,pos,'en');
    assert.deepEqual(flowResult.options.map(o=>o.label),['y']);
    assert.equal(flowResult.options[0].apply,'y: ');
  });

  await test('value completion for fields, enums and booleans replaces only the token',()=>{
    const text=base.replace('field: depth','field: dep|th');
    const pos=at(text,'|');
    const clean=text.replace('|','');
    const result=completeSource(clean,pos,'en');
    assert.equal(clean.slice(result.from,result.to),'depth');
    assert.deepEqual(result.options.map(o=>o.label),dataFields);
    const accepted=clean.slice(0,result.from)+result.options.find(o=>o.label==='pressure[1]').apply+clean.slice(result.to);
    assert.ok(accepted.includes('    field: pressure[1]\n    label: "DEPTH"'));
    assert.deepEqual(validateSource(accepted,'en'),[]);
    const graph='width: 800\nheight: 300\ngraph:\n  axes:\n    time_axis:\n      tick_format: ';
    const formats=completeSource(graph,graph.length,'bg');
    assert.deepEqual(formats.options.map(o=>o.apply),['"mm:ss"','mm','seconds']);
    assert.match(formats.options[1].detail,/минути/i);
    const show='width: 800\nheight: 300\ngraph:\n  gas_changes: { show: t';
    assert.deepEqual(completeSource(show,show.length,'en').options.map(o=>o.label),['true','false']);
    const type='width: 800\nheight: 300\nitems:\n  - type: ';
    assert.deepEqual(completeSource(type,type.length,'en').options.map(o=>o.label),['text','data','line','square']);
    const compute='width: 800\nheight: 300\nitems:\n  - type: data\n    compute: "{fra';
    const placeholders=completeSource(compute,compute.length,'en');
    assert.equal(placeholders.from,compute.length-3);
    assert.ok(placeholders.options.some(o=>o.label==='fractionO2'));
  });

  await test('completion keeps an existing colon and returns null in comments or plain strings',()=>{
    const text=base.replace('label: "DEPTH"','lab: "DEPTH"');
    const pos=at(text,'lab:')+3;
    const result=completeSource(text,pos,'en');
    assert.equal(text.slice(result.from,result.to),'lab');
    assert.equal(result.options.find(o=>o.label==='label').apply,'label');
    assert.equal(completeSource('# wid','# wid'.length,'en'),null);
    const label=base.replace('label: "DEPTH"','label: "DEP');
    assert.equal(completeSource(label,at(label,'"DEP')+4,'en'),null);
  });

  await test('items sequence completion offers new items',()=>{
    const text='width: 100\nheight: 100\nitems:\n  ';
    const result=completeSource(text,text.length,'en');
    assert.deepEqual(result.options.map(o=>o.label),['- type: data','- type: text','- type: line','- type: square']);
    assert.equal(result.options[0].apply,'- type: data\n    field: ');
  });

  await test('reference has every catalog area in both languages with copyable examples',()=>{
    const en=referenceEntries('en'), bg=referenceEntries('bg');
    assert.equal(en.length,bg.length);
    const keys=new Set(en.map(e=>e.key));
    for(const key of ['width','height','background_image','units.pressure','units.temperature','default_label_font.width_scale','items[].type','items[].fahrenheit_precision','items[].precision','items[].compute','items[].label_font.size','pressure[0]','ppo2_sensors[2]','temperature','graph.axes.time_axis.tick_format','graph.gas_changes.label_position','graph.deco_ceiling.style','graph.axes.grid_interval.time','graph.indicator.size']){
      assert.ok(keys.has(key),key);
    }
    assert.equal(keys.size,en.length,'unique keys');
    for(const [i,entry] of en.entries()){
      assert.ok(entry.description&&entry.example&&entry.group,entry.key);
      assert.ok(bg[i].description&&bg[i].description!==entry.description||/^[A-Z0-9]+$/.test(entry.description),entry.key);
      assert.notEqual(bg[i].group,entry.group);
    }
    const temperature=en.find(e=>e.key==='Temperature');
    assert.ok(temperature.snippet.startsWith('- type: data\n  field: temperature'));
    assert.ok(bg.some(e=>e.key==='Температура'&&e.snippet===temperature.snippet));
    for(const entry of en.filter(e=>e.snippet)){
      const change=insertSnippet(base,base.length,entry.snippet);
      assert.ok(change,entry.key);
      const next=apply(base,change);
      assert.deepEqual(errors(next),[],entry.key+'\n'+next);
    }
  });

  await test('temperature snippet inserts after the current item with matching indent as one change',async()=>{
    const original=await readFile(templateDir+'shearwater-perdix-ai-cc-tech.yaml','utf8');
    const snippet=referenceEntries('en').find(e=>e.key==='Temperature').snippet;
    const pos=at(original,'field: time');
    const change=insertSnippet(original,pos,snippet);
    assert.equal(change.from,change.to);
    const next=apply(original,change);
    assert.ok(next.includes('    data_position:  { x: 290, y: 220 }\n  - type: data\n    field: temperature\n    label: "TEMP"\n'));
    assert.ok(next.includes('  # Top row'));
    assert.deepEqual(errors(next),[]);
    const parsed=parseTemplate(next,'x');
    assert.equal(parsed.items.length,parseTemplate(original,'x').items.length+1);
    assert.equal(parsed.items[2].field,'temperature');
    // Undo is a single reverse change.
    const undone=next.slice(0,change.from)+original.slice(change.from,change.to)+next.slice(change.from+change.insert.length);
    assert.equal(undone,original);
    const end=insertSnippet(original,original.length,snippet);
    assert.ok(apply(original,end).trimEnd().endsWith('fahrenheit_precision: 0'));
  });

  await test('snippets handle missing, empty and zero-indent items',()=>{
    const snippet='- type: text\n  text: "OC"\n  position: { x: 20, y: 20 }';
    for(const text of ['width: 100\nheight: 100\n','width: 100\nheight: 100\nitems:\n','width: 100\nheight: 100\nitems: []\n','width: 100\nheight: 100\nitems: # list\n','width: 100\nheight: 100\nitems:\n- type: text\n  text: a\n  position: {x: 1, y: 1}\n']){
      const change=insertSnippet(text,0,snippet);
      assert.ok(change,text);
      const next=apply(text,change);
      assert.deepEqual(errors(next),[],next);
      assert.equal(parseTemplate(next,'x').items.at(-1).text,'OC',next);
    }
    assert.equal(insertSnippet('width: 100\nheight: 100\nitems: [{type: text}]\n',0,snippet),null);
    assert.equal(insertSnippet('width: [\n',0,snippet),null);
    assert.equal(insertSnippet('- a\n',0,snippet),null);
  });

  await test('section snippets go into their parent and refuse duplicates',async()=>{
    const original=await readFile(templateDir+'profile-simple.yaml','utf8');
    const entries=referenceEntries('en');
    const gas=entries.find(e=>e.key==='Gas changes').snippet;
    const next=apply(original,insertSnippet(original,0,gas));
    assert.match(next,/\n  gas_changes:\n    show: true\n/);
    assert.deepEqual(errors(next),[]);
    assert.equal(parseTemplate(next,'x').graph.gas_changes.show,true);
    assert.equal(insertSnippet(next,0,gas),null);
    const units=entries.find(e=>e.key==='Units').snippet;
    const withUnits=apply(base,insertSnippet(base,0,units));
    assert.ok(withUnits.endsWith('units:\n  depth: ft\n  pressure: psi\n  temperature: F\n'));
    assert.equal(insertSnippet(withUnits,0,units),null);
    assert.equal(insertSnippet(base,0,'nonsense: 1'),null);
  });
}finally{
  await server.close();
}

console.log(results.join('\n'));
if(failures){
  console.error(`${failures} schema check(s) failed`);
  process.exit(1);
}
console.log('schema checks passed');
