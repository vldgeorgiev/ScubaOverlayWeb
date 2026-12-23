// Independent checks for src/schema/template.schema.yaml with Ajv (draft 2020-12), plus parity between the
// portable schema, the generator, the editor helpers and the Bulgarian and snippet companion files.
// Run with: node scripts/schema-validator.mjs
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import {parse} from 'yaml';
import {createServer} from 'vite';
import {schemaFromYaml,schemaJson} from './build-schema.mjs';

const Ajv2020=Ajv2020Module.default??Ajv2020Module;
const rootDir=fileURLToPath(new URL('..',import.meta.url));
const schemaDir=rootDir+'src/schema/';
const templateDir=rootDir+'src/templates/';
const server=await createServer({root:rootDir,logLevel:'error',server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
let failures=0;
const results=[];
const test=async(name,fn)=>{
  try{await fn();results.push('ok   '+name);}
  catch(error){failures++;results.push('FAIL '+name+'\n     '+String(error?.stack??error).split('\n').slice(0,8).join('\n     '));}
};

/** Every x- annotation keyword used in the schema, registered so Ajv strict mode accepts them. */
function annotations(value,out=new Set()){
  if(Array.isArray(value)) value.forEach(item=>annotations(item,out));
  else if(value&&typeof value==='object') for(const [key,child] of Object.entries(value)){
    if(key.startsWith('x-')) out.add(key);
    if(key!=='examples'&&key!=='default'&&key!=='const'&&key!=='enum') annotations(child,out);
  }
  return out;
}

/** Walk schema objects with editor help ids: property paths without "properties", $defs as $defs.name. */
function walk(node,id,visit){
  if(!node||typeof node!=='object') return;
  visit(node,id);
  for(const [key,child] of Object.entries(node.properties??{})) walk(child,id?id+'.'+key:key,visit);
}

try{
  const schemaText=await readFile(schemaDir+'template.schema.yaml','utf8');
  const bgText=await readFile(schemaDir+'template.bg.yaml','utf8');
  const snippetsText=await readFile(schemaDir+'template.snippets.yaml','utf8');
  const schema=schemaFromYaml(schemaText);
  const bg=parse(bgText);
  const snippetList=parse(snippetsText);
  const ajv=new Ajv2020({strict:true,allErrors:true,allowUnionTypes:true});
  for(const keyword of annotations(schema)) ajv.addKeyword(keyword);
  const validate=ajv.compile(schema);
  const valid=data=>{const ok=validate(data);return ok?true:validate.errors;};
  const at=pointer=>{
    const check=ajv.getSchema(schema.$id+'#'+pointer);
    assert.ok(check,'no schema at '+pointer);
    return check;
  };
  const mod=await server.ssrLoadModule('/src/template-schema.ts');
  const {parseTemplate,maxTemplateItems}=await server.ssrLoadModule('/src/template.ts');
  const editorErrors=text=>mod.validateSource(text,'en').filter(d=>d.severity==='error');
  const base='width: 400\nheight: 300\nitems:\n  - type: data\n    field: depth\n    label: "DEPTH"\n    label_position: { x: 10, y: 10 }\n    data_position: { x: 10, y: 40 }\n';
  const builtins=(await readdir(templateDir)).filter(name=>name.endsWith('.yaml')).sort();

  await test('schema is valid draft 2020-12 and compiles in Ajv strict mode',()=>{
    assert.equal(schema.$schema,'https://json-schema.org/draft/2020-12/schema');
    assert.equal(ajv.validateSchema(schema),true,JSON.stringify(ajv.errors));
    assert.equal(typeof validate,'function');
  });

  await test('generated JSON is standalone, reproducible and matches the YAML',()=>{
    const first=schemaJson(schemaText), second=schemaJson(schemaText);
    assert.equal(first,second);
    assert.ok(first.endsWith('}\n')&&first.includes('\n  "$defs": {'));
    const json=JSON.parse(first);
    assert.deepEqual(json,schema);
    const refs=[...first.matchAll(/"\$ref": "([^"]+)"/g)].map(m=>m[1]);
    assert.ok(refs.length>10);
    for(const ref of refs) assert.match(ref,/^#\/\$defs\/\w+$/,ref);
    assert.doesNotMatch(first,/https?:\/\/(?!json-schema\.org\/draft\/2020-12\/schema")/);
    assert.throws(()=>schemaFromYaml(schemaText.replace('$ref: "#/$defs/itemFont"','$ref: "https://example.com/font.json"')),/Non-local/);
    assert.throws(()=>schemaFromYaml(schemaText.replace('$ref: "#/$defs/itemFont"','$ref: "#/$defs/missing"')),/Unresolved/);
  });

  await test('all seven shipped layouts validate with Ajv and the generator',async()=>{
    assert.equal(builtins.length,7);
    let profiles=0, instruments=0;
    for(const name of builtins){
      const text=await readFile(templateDir+name,'utf8');
      assert.equal(valid(parse(text)),true,name+' '+JSON.stringify(validate.errors));
      const template=parseTemplate(text,name);
      if(template.items.length) instruments++;
      else profiles++;
    }
    assert.equal(profiles,2);
    assert.equal(instruments,5);
  });

  await test('hard errors agree between Ajv, the editor and the generator',()=>{
    const invalid=[
      ['missing width','height: 300\ngraph:\n  width: 100\n'],
      ['fractional width',base.replace('width: 400','width: 400.5')],
      ['tiny height',base.replace('height: 300','height: 1')],
      ['huge width',base.replace('width: 400','width: 1921')],
      ['quoted height',base.replace('height: 300','height: "300"')],
      ['unknown item type',base.replace('type: data','type: image')],
      ['missing endpoint','width: 100\nheight: 100\nitems: [{type: line, start: {x: 4, y: 1}}]'],
      ['missing coordinate','width: 100\nheight: 100\nitems: [{type: square, position: {x: 0}, size: 10}]'],
      ['invalid side','width: 100\nheight: 100\nitems: [{type: square, position: {x: 0, y: 0}, size: 0}]'],
      ['nothing to draw','width: 100\nheight: 100\n'],
      ['empty items and graph','width: 100\nheight: 100\nitems: []\ngraph: {}\n'],
      ['too many items','width: 100\nheight: 100\nitems:\n'+'  - {type: text, text: a, position: {x: 1, y: 1}}\n'.repeat(maxTemplateItems+1)],
      ['scalar item','width: 100\nheight: 100\nitems:\n  - just text\n'],
      ['root list','- a\n'],
    ];
    for(const [name,text] of invalid){
      assert.notEqual(valid(parse(text)),true,name);
      assert.ok(editorErrors(text).length>0,name);
      assert.throws(()=>parseTemplate(text,'x'),name);
    }
    // Generator boundaries match the schema limits.
    const frame=schema.properties.width;
    for(const size of [frame.minimum,frame.maximum]){
      const text=base.replace('width: 400','width: '+size);
      assert.equal(valid(parse(text)),true,String(size));
      parseTemplate(text,'x');
    }
    assert.equal(schema.properties.items.maxItems,maxTemplateItems);
    assert.deepEqual(schema.required,['width','height']);
  });

  await test('editor property errors are schema violations: types, ranges, enums',()=>{
    const cases=[
      base.replace('label: "DEPTH"','label: "DEPTH"\n    label_font: { size: big }'),
      base+'default_data_font: { size: 400 }\n',
      base+'default_data_font: { width_scale: 0.1 }\n',
      base.replace('field: depth','field: depth\n    precision: 9'),
      base+'units: { depth: yards }\n',
      base+'background_color: #ffffff\n',
      base+'background_color: 12\n',
      base+'template_name: 12\n',
      base+'units: metric\n',
      base.replace('field: depth','field: 3'),
      'width: 800\nheight: 300\ngraph:\n  line: { thickness: 0 }\n',
      'width: 800\nheight: 300\ngraph:\n  axes:\n    time_axis: { tick_format: hours }\n',
      'width: 800\nheight: 300\ngraph:\n  deco_ceiling: { style: dotted }\n',
      'width: 800\nheight: 300\ngraph:\n  gas_changes: { show: yes }\n',
      'width: 800\nheight: 300\ngraph:\n  axes: { grid_interval: { time: 10 } }\n',
      'width: 800\nheight: 300\ngraph:\n  width: 0\n',
      'width: 400\nheight: 300\nitems:\n  - type: text\n    text: [a]\n    position: { x: 1, y: 1 }\n',
    ];
    for(const text of cases){
      assert.ok(editorErrors(text).length>0,'editor '+text);
      assert.notEqual(valid(parse(text)),true,'ajv '+text);
    }
  });

  await test('editor warnings stay valid for external validators',()=>{
    const cases=[
      base.replace('field: depth','field: dept\n    colour: red').replace('width: 400','width: 400\nx-author: me\nfavourite: 1'),
      base.replace('data_position: { x: 10, y: 40 }','data_position: { x: 900, y: -4 }\n    text: "x"'),
      base+'  - type: data\n    compute: "{fractionO2:3q} {pressure[7]}"\n    data_position: { x: 1, y: 1 }\n    fahrenheit_precision: 0\n',
      base+'graph:\n  width: 100\n',
      base.replace('field: depth','field: depth\n    precision: 1.5'),
      base.replace('field: depth','field: ppo2_sensors[5]'),
      'width: 400\nheight: 300\nitems:\n  - type: text\n',
      'width: 800\nheight: 300\ngraph:\n  position: { x: 50, y: 40 }\n  width: 780\n',
      base+'items_note: 1\nx_extension: { anything: [1, 2] }\n',
    ];
    for(const text of cases){
      assert.deepEqual(editorErrors(text),[],text);
      assert.ok(mod.validateSource(text,'en').length>0,'expected a warning: '+text);
      assert.equal(valid(parse(text)),true,text+'\n'+JSON.stringify(validate.errors));
      parseTemplate(text,'x');
    }
    // An empty label means no label in both the editor and the schema.
    const empty=base.replace('label: "DEPTH"','label:');
    assert.deepEqual(mod.validateSource(empty,'en'),[]);
    assert.equal(valid(parse(empty)),true);
  });

  await test('item variants: text, data and shape keys, discriminator and oneOf',()=>{
    const item=at('/$defs/item');
    assert.equal(item({type:'text',text:'CC',position:{x:1,y:2},font:{size:20}}),true);
    assert.equal(item({type:'data',field:'depth',label:null,label_font:{color:'#fff'},unit:'m',precision:1}),true);
    assert.equal(item({type:'data',field:'pressure[12]'}),true);
    assert.equal(item({type:'chart'}),false);
    assert.equal(item({text:'missing type'}),false);
    assert.equal(item({type:'text',font:{size:2}}),false);
    assert.equal(item({type:'data',data_position:{x:'left'}}),false);
    const variants=schema.$defs.item.oneOf.map(ref=>schema.$defs[ref.$ref.split('/').pop()].properties.type.const);
    assert.deepEqual(variants.sort(),['data','line','square','text']);
    const line={type:'line',start:{x:1,y:2},end:{x:20,y:20}};
    const square={type:'square',position:{x:4,y:5},size:10,fill_color:'#123456'};
    for(const shape of [line,square]){
      assert.ok(item(shape));
      assert.ok(!item({...shape,thickness:0}));
    }
    assert.ok(!item({...line,start:{y:2}}));
    assert.ok(!item({...square,size:-1}));
  });

  await test('field catalog accepts listed fields and any sensor index',()=>{
    const known=at('/$defs/knownField');
    for(const name of mod.dataFields) assert.equal(known(name),true,name);
    for(const name of ['pressure[7]','ppo2_sensors[12]','pressure[01]']) assert.equal(known(name),true,name);
    for(const name of ['dept','pressure[]','pressure[-1]','pressure','ppo2_sensors[a]']) assert.equal(known(name),false,name);
    assert.ok(mod.dataFields.includes('pressure[3]')&&!mod.dataFields.includes('pressure[4]'));
    assert.ok(mod.dataFields.includes('ppo2_sensors[2]')&&!mod.dataFields.includes('ppo2_sensors[3]'));
  });

  await test('every example validates against its own schema',()=>{
    let count=0;
    const visit=(node,pointer)=>{
      if(Array.isArray(node)) return node.forEach((child,i)=>visit(child,pointer+'/'+i));
      if(!node||typeof node!=='object') return;
      if(Array.isArray(node.examples)){
        for(const example of node.examples){
          const check=at(pointer);
          assert.equal(check(example),true,pointer+' '+JSON.stringify(example)+' '+JSON.stringify(check.errors));
          count++;
        }
      }
      for(const [key,child] of Object.entries(node)){
        if(key!=='examples'&&key!=='default'&&key!=='enum'&&key!=='const') visit(child,pointer+'/'+key.replace(/~/g,'~0').replace(/\//g,'~1'));
      }
    };
    visit(schema,'');
    assert.ok(count>80,String(count));
    // Defaults are valid too.
    assert.equal(at('/properties/graph/properties/position')(schema.properties.graph.properties.position.default),true);
  });

  await test('reference examples are copyable YAML for their key',()=>{
    for(const entry of mod.referenceEntries('en')){
      const parsed=parse(entry.example);
      assert.ok(parsed&&typeof parsed==='object',entry.key);
      if(entry.snippet) continue;
      const leaf=entry.key.replace(/^items\[\]\./,'').split('.').pop();
      assert.ok(leaf in (Array.isArray(parsed)?parsed[0]:parsed)||/\[\d\]$|^\w+$/.test(entry.key),entry.key+': '+entry.example);
    }
  });

  await test('translations: every English description, value, field, group and snippet has Bulgarian text',()=>{
    const ids=new Set();
    const check=(node,id)=>{
      // The field catalog's own description is schema documentation; its entries are checked below.
      if(typeof node.description!=='string'||id==='$defs.knownField') return;
      ids.add(id);
      const entry=bg.properties[id];
      const text=typeof entry==='string'?entry:entry?.description;
      assert.ok(text&&text!==node.description||/^[A-Z0-9 ]+$/.test(node.description),'missing Bulgarian help for '+id);
      if(node['x-enum-help']){
        assert.deepEqual(Object.keys(node['x-enum-help']),node.enum,id);
        assert.deepEqual(Object.keys(entry.values??{}),node.enum,'Bulgarian values for '+id);
      }
    };
    for(const [key,child] of Object.entries(schema.properties)) walk(child,key,check);
    for(const [key,child] of Object.entries(schema.$defs)) walk(child,'$defs.'+key,check);
    assert.deepEqual(Object.keys(bg.properties).filter(id=>!ids.has(id)),[],'orphan Bulgarian ids');
    assert.deepEqual(Object.keys(bg.groups),Object.keys(schema['x-groups']));
    const fields=schema.$defs.knownField.anyOf.map(entry=>entry.const??entry['x-name']);
    assert.deepEqual(Object.keys(bg.fields),fields);
    assert.deepEqual(Object.keys(bg.snippets),snippetList.map(item=>item.id));
    for(const item of snippetList){
      assert.ok(bg.snippets[item.id].name&&bg.snippets[item.id].description,item.id);
      assert.notEqual(bg.snippets[item.id].description,item.description,item.id);
    }
    const en=mod.referenceEntries('en'), bgEntries=mod.referenceEntries('bg');
    assert.equal(en.length,bgEntries.length);
    for(const [i,entry] of en.entries()){
      assert.equal(bgEntries[i].example,entry.example);
      assert.ok(bgEntries[i].description,entry.key);
    }
  });

  await test('snippets are unique, valid and insert cleanly',()=>{
    assert.equal(new Set(snippetList.map(item=>item.id)).size,snippetList.length);
    for(const item of snippetList){
      assert.ok(typeof item.body==='string'&&!item.body.endsWith('\n'),item.id);
      const change=mod.insertSnippet(base,base.length,item.body);
      assert.ok(change,item.id);
      const next=base.slice(0,change.from)+change.insert+base.slice(change.to);
      assert.deepEqual(editorErrors(next),[],item.id);
      assert.equal(valid(parse(next)),true,item.id+' '+JSON.stringify(validate.errors));
    }
    const reference=mod.referenceEntries('en').filter(entry=>entry.snippet);
    assert.deepEqual(reference.map(entry=>entry.snippet),snippetList.map(item=>item.body));
    assert.deepEqual(mod.referenceEntries('bg').filter(entry=>entry.snippet).map(entry=>entry.key),snippetList.map(item=>bg.snippets[item.id].name));
  });

  await test('completion and reference cover every schema property',()=>{
    const keys=new Set(mod.referenceEntries('en').map(entry=>entry.key));
    const expect=(node,path)=>{
      for(const [name,child] of Object.entries(node.properties??{})){
        const resolved=child.$ref?schema.$defs[child.$ref.split('/').pop()]:child;
        const key=path?path+'.'+name:name;
        assert.ok(keys.has(key),key);
        if(resolved.type==='object') expect(resolved,key);
      }
    };
    expect(schema,'');
    for(const ref of schema.$defs.item.oneOf) expect(schema.$defs[ref.$ref.split('/').pop()],'items[]');
    const root=mod.completeSource('width: 1\nheight: 1\n','width: 1\nheight: 1\n'.length,'en');
    assert.deepEqual(root.options.map(o=>o.label).sort(),Object.keys(schema.properties).filter(k=>k!=='width'&&k!=='height').sort());
    const enumText='width: 800\nheight: 300\ngraph:\n  deco_ceiling:\n    style: ';
    assert.deepEqual(mod.completeSource(enumText,enumText.length,'en').options.map(o=>o.label),schema.properties.graph.properties.deco_ceiling.properties.style.enum);
  });

  await test('changing the schema changes validation, suggestions and the reference',()=>{
    const sources={...mod.templateSchemaSources};
    assert.equal(sources.schema,schemaText);
    const changed=sources.schema
      .replace(/(itemFont:[\s\S]*?size:[\s\S]*?maximum: )180/,'$1200')
      .replace('enum: [filled, line, both]','enum: [filled, line, both, dotted]')
      .replace(/\n {10}thickness:\n/,'\n          opacity:\n            description: Line opacity.\n            type: number\n            minimum: 0\n            maximum: 1\n            examples: [0.5]$&');
    assert.notEqual(changed,sources.schema);
    const custom=mod.createTemplateSchema({...sources,schema:changed,bg:sources.bg.replace('properties:\n','properties:\n  graph.line.opacity: Непрозрачност на линията.\n')});
    const font=base+'default_data_font: { size: 190 }\n';
    assert.ok(editorErrors(font).length>0);
    assert.deepEqual(custom.validateSource(font,'en'),[]);
    const style='width: 800\nheight: 300\ngraph:\n  deco_ceiling: { style: dotted }\n';
    assert.ok(editorErrors(style).length>0);
    assert.deepEqual(custom.validateSource(style,'en').filter(d=>d.severity==='error'),[]);
    const line='width: 800\nheight: 300\ngraph:\n  line:\n    ';
    assert.ok(!mod.completeSource(line,line.length,'en').options.some(o=>o.label==='opacity'));
    const option=custom.completeSource(line,line.length,'bg').options.find(o=>o.label==='opacity');
    assert.equal(option.detail,'Непрозрачност на линията.');
    assert.match(custom.validateSource(line+'opacity: 2\n','en')[0].message,/opacity must be from 0 to 1/);
    const entry=custom.referenceEntries('en').find(e=>e.key==='graph.line.opacity');
    assert.equal(entry.example,'opacity: 0.5');
    assert.throws(()=>mod.createTemplateSchema({...sources,schema:sources.schema.replace('$ref: "#/$defs/itemFont"','$ref: "other.json#/font"')}),/local/);
  });
}finally{
  await server.close();
}

console.log(results.join('\n'));
if(failures){
  console.error(`${failures} schema validator check(s) failed`);
  process.exit(1);
}
console.log('schema validator checks passed');
