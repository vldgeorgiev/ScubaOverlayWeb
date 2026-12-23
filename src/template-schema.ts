/**
 * Template validation, completion, reference and snippet helpers derived from the bundled YAML JSON Schema.
 * The schema in src/schema/template.schema.yaml is the single source for property definitions. Bulgarian help
 * and snippets live in companion YAML files. Everything here is synchronous, local and never throws on
 * incomplete template input. Offsets are zero-based UTF-16 positions into the YAML source.
 */
import {isMap,isScalar,isSeq,parseDocument,visit,type Document,type Node as YamlNode,type Pair,type YAMLMap} from 'yaml';
import {backgroundSource} from './background';
import type {Language} from './language';
import {maxTemplateBytes} from './template';
import schemaYaml from './schema/template.schema.yaml?raw';
import bgYaml from './schema/template.bg.yaml?raw';
import snippetsYaml from './schema/template.snippets.yaml?raw';

export type Diagnostic={from:number;to:number;severity:'error'|'warning';message:string};
export type Completion={label:string;apply:string;detail:string};
export type CompletionResult={from:number;to:number;options:Completion[]};
export type ReferenceEntry={key:string;description:string;example:string;group:string;snippet?:string};
export type SnippetChange={from:number;to:number;insert:string};
/** Trusted YAML sources for the schema and its companion files. */
export type SchemaSources={schema:string;bg:string;snippets:string};

type Text=readonly [en:string,bg:string];
type Kind='map'|'seq'|'int'|'number'|'string'|'color'|'bool'|'enum'|'field'|'compute'|'image';

type SchemaNode={
  kind:Kind;
  help:Text;
  example:string;
  group:string;
  min?:number;
  max?:number;
  values?:readonly string[];
  valueHelp?:Readonly<Record<string,Text>>;
  children?:Readonly<Record<string,SchemaNode>>;
  /** Coordinate axis checked against the frame size. */
  axis?:'x'|'y';
  /** Insert value form for completions, for example a flow mapping. */
  applyValue?:string;
  nullable?:boolean;
  required?:boolean;
  default?:unknown;
  maxItems?:number;
};

type FieldInfo={name:string;help:Text};
type IndexedField={pattern:RegExp;common:number};
type Snippet={key:Text;help:Text;snippet:string};

type Catalog={
  root:SchemaNode;
  rootChildren:Readonly<Record<string,SchemaNode>>;
  required:readonly string[];
  itemsKey:string;
  discriminator:string;
  variants:Readonly<Record<string,Readonly<Record<string,SchemaNode>>>>;
  anyItem:Readonly<Record<string,SchemaNode>>;
  groupNames:Readonly<Record<string,Text>>;
  fieldList:readonly FieldInfo[];
  namedFields:ReadonlySet<string>;
  indexedFields:readonly IndexedField[];
  snippets:readonly Snippet[];
  /** Property names whose values are compute expressions, for placeholder completion. */
  computeKeys:ReadonlySet<string>;
};

// ---------------------------------------------------------------------------
// Schema loading: YAML with source-preserving examples, local $ref only

type Json=Record<string,unknown>;
const isObject=(value:unknown):value is Json=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/** Convert trusted YAML to plain values and keep the source text of the first example of each schema. */
function loadYaml(source:string,examples?:WeakMap<object,string>):unknown{
  const doc=parseDocument(source,{prettyErrors:false,uniqueKeys:true});
  if(doc.errors.length) throw Error('Schema YAML: '+doc.errors[0].message);
  const convert=(node:unknown):unknown=>{
    if(isMap(node)){
      const out:Json={};
      for(const pair of node.items){
        const key=isScalar(pair.key)?String(pair.key.value):'';
        out[key]=convert(pair.value);
        if(key==='examples'&&examples&&isSeq(pair.value)&&pair.value.items[0]){
          examples.set(out,exampleSource(source,pair.value.items[0] as YamlNode));
        }
      }
      return out;
    }
    if(isSeq(node)) return node.items.map(convert);
    if(isScalar(node)) return node.value;
    if(node==null) return null;
    throw Error('Schema YAML must not use aliases or tags.');
  };
  return convert(doc.contents);
}

/** Source text of an example value, dedented. A block value keeps its lines and gets a leading newline. */
function exampleSource(source:string,node:YamlNode){
  const [start,end]=node.range??[0,0];
  const text=source.slice(start,end).replace(/\s+$/,'');
  if(!text.includes('\n')) return text;
  const col=start-(source.lastIndexOf('\n',start-1)+1);
  return '\n'+text.split('\n').map((line,i)=>i?line.slice(col):line).join('\n');
}

type Layer={obj:Json;id:string};

/** Follow local $ref chains. Layers run from the referring site to the target; earlier layers win. */
function layers(schema:Json,obj:Json,id:string,depth=0):Layer[]{
  const ref=obj.$ref;
  if(typeof ref!=='string') return [{obj,id}];
  if(depth>16) throw Error('Schema $ref chain too deep at '+id);
  return [{obj,id},...layers(schema,pointer(schema,ref),refId(ref),depth+1)];
}

function pointer(schema:Json,ref:string):Json{
  if(!ref.startsWith('#/')) throw Error('Only local schema references are supported: '+ref);
  let at:unknown=schema;
  for(const part of ref.slice(2).split('/').map(p=>p.replace(/~1/g,'/').replace(/~0/g,'~'))){
    at=isObject(at)||Array.isArray(at)?(at as Record<string,unknown>)[part]:undefined;
  }
  if(!isObject(at)) throw Error('Unresolved schema reference '+ref);
  return at;
}

const refId=(ref:string)=>ref.slice(2).split('/').filter(part=>part!=='properties').join('.');
const owner=(stack:Layer[],key:string)=>stack.find(layer=>key in layer.obj);
const get=(stack:Layer[],key:string)=>owner(stack,key)?.obj[key];

type BgHelp=string|{description?:string;values?:Record<string,string>};

function compile(sources:SchemaSources):Catalog{
  const exampleText=new WeakMap<object,string>();
  const schema=loadYaml(sources.schema,exampleText);
  const bg=loadYaml(sources.bg) as {groups?:Record<string,string>;properties?:Record<string,BgHelp>;fields?:Record<string,string>;snippets?:Record<string,{name?:string;description?:string}>};
  const snippetList=loadYaml(sources.snippets);
  if(!isObject(schema)||!isObject(schema.properties)) throw Error('The template schema must be an object with properties.');
  const bgHelp=(id:string)=>{const entry=bg.properties?.[id];return typeof entry==='string'?entry:entry?.description;};
  const bgValues=(id:string)=>{const entry=bg.properties?.[id];return typeof entry==='object'?entry.values:undefined;};

  const groups=isObject(schema['x-groups'])?schema['x-groups'] as Record<string,string>:{};
  const groupNames=Object.fromEntries(Object.entries(groups).map(([key,en])=>[key,[en,bg.groups?.[key]??en] as Text]));

  const kindOf=(stack:Layer[]):Kind=>{
    const format=get(stack,'x-format');
    if(format==='color'||format==='image'||format==='field'||format==='compute') return format;
    if(Array.isArray(get(stack,'enum'))) return 'enum';
    const types=[get(stack,'type')].flat();
    if(types.includes('object')||isObject(get(stack,'properties'))) return 'map';
    if(types.includes('array')) return 'seq';
    if(types.includes('boolean')) return 'bool';
    if(types.includes('integer')||get(stack,'x-integer')) return 'int';
    if(types.includes('number')) return 'number';
    return 'string';
  };

  const build=(obj:Json,id:string,name:string,parentGroup:string):SchemaNode=>{
    const stack=layers(schema,obj,id);
    const kind=kindOf(stack);
    const description=owner(stack,'description');
    const en=String(description?.obj.description??'');
    const exampleOwner=owner(stack,'examples');
    const source=exampleOwner?exampleText.get(exampleOwner.obj):undefined;
    const node:SchemaNode={
      kind,
      help:[en,description&&bgHelp(description.id)||en],
      example:source===undefined?'':source.startsWith('\n')?name+':'+source.replace(/\n/g,'\n  '):`${name}: ${source}`,
      group:String(get(stack,'x-group')??parentGroup),
    };
    const min=get(stack,'minimum'), max=get(stack,'maximum');
    if(typeof min==='number') node.min=min;
    if(typeof max==='number') node.max=max;
    const axis=get(stack,'x-axis');
    if(axis==='x'||axis==='y') node.axis=axis;
    const insert=get(stack,'x-insert');
    if(typeof insert==='string') node.applyValue=insert;
    if([get(stack,'type')].flat().includes('null')) node.nullable=true;
    if(get(stack,'default')!==undefined) node.default=get(stack,'default');
    const maxItems=get(stack,'maxItems');
    if(typeof maxItems==='number') node.maxItems=maxItems;
    if(kind==='enum'){
      node.values=(get(stack,'enum') as unknown[]).map(String);
      const help=owner(stack,'x-enum-help');
      if(help&&isObject(help.obj['x-enum-help'])){
        const values=bgValues(help.id)??{};
        node.valueHelp=Object.fromEntries(Object.entries(help.obj['x-enum-help'] as Record<string,string>).map(([k,v])=>[k,[v,values[k]??v] as Text]));
      }
    }
    if(kind==='bool') node.values=['true','false'];
    const props=owner(stack,'properties');
    if(kind==='map'&&props&&isObject(props.obj.properties)){
      const children:Record<string,SchemaNode>={};
      const required=get(stack,'required');
      for(const [key,child] of Object.entries(props.obj.properties)){
        if(!isObject(child)) continue;
        children[key]=build(child,props.id?props.id+'.'+key:key,key,node.group);
        children[key].required=Array.isArray(required)&&required.includes(key);
      }
      node.children=children;
    }
    return node;
  };

  const rootChildren:Record<string,SchemaNode>={};
  for(const [key,child] of Object.entries(schema.properties as Json)){
    if(isObject(child)) rootChildren[key]=build(child,key,key,'frame');
  }
  const root:SchemaNode={kind:'map',help:['Template','Шаблон'],example:'',group:'frame',children:rootChildren};
  const required=Array.isArray(schema.required)?schema.required.map(String):[];

  // Item variants: the array property whose items select a variant with x-discriminator.
  let itemsKey='', discriminator='';
  const variants:Record<string,Record<string,SchemaNode>>={};
  for(const [key,child] of Object.entries(schema.properties as Json)){
    if(!isObject(child)||!isObject(child.items)) continue;
    const items=layers(schema,child.items,key+'[]');
    const disc=get(items,'x-discriminator'), options=get(items,'oneOf');
    if(typeof disc!=='string'||!Array.isArray(options)) continue;
    itemsKey=key;
    discriminator=disc;
    for(const option of options){
      if(!isObject(option)) continue;
      const stack=layers(schema,option,key+'[]');
      const props=owner(stack,'properties');
      if(!props||!isObject(props.obj.properties)) continue;
      const tag=props.obj.properties[disc];
      const value=isObject(tag)?get(layers(schema,tag,''),'const'):undefined;
      if(typeof value!=='string') throw Error('Each item variant needs a const '+disc);
      variants[value]={...build(option,key+'[]',key,rootChildren[key].group).children};
    }
  }
  const anyItem:Record<string,SchemaNode>={};
  for(const children of Object.values(variants)) for(const [name,node] of Object.entries(children)) anyItem[name]??=node;

  // Field catalog: named consts and indexed patterns with the usual number of entries.
  const fieldList:FieldInfo[]=[];
  const namedFields=new Set<string>();
  const indexedFields:IndexedField[]=[];
  const catalogRef=findKey(schema,'x-catalog');
  const catalog=typeof catalogRef==='string'?pointer(schema,catalogRef).anyOf:undefined;
  for(const entry of Array.isArray(catalog)?catalog:[]){
    if(!isObject(entry)) continue;
    const en=String(entry.description??'');
    if(typeof entry.const==='string'){
      namedFields.add(entry.const);
      fieldList.push({name:entry.const,help:[en,bg.fields?.[entry.const]??en]});
    }else if(typeof entry.pattern==='string'&&typeof entry['x-name']==='string'){
      const label=entry['x-name'], common=Number(entry['x-common']??0);
      indexedFields.push({pattern:new RegExp(entry.pattern),common});
      const bgText=bg.fields?.[label]??en;
      for(let i=0;i<common;i++){
        fieldList.push({name:label.replace('{i}',String(i)),help:[en.replace('{n}',String(i+1)),bgText.replace('{n}',String(i+1))]});
      }
    }
  }

  const snippets:Snippet[]=(Array.isArray(snippetList)?snippetList:[]).filter(isObject).map(item=>{
    const id=String(item.id), names=bg.snippets?.[id];
    const name=String(item.name??id), help=String(item.description??'');
    return {key:[name,names?.name??name],help:[help,names?.description??help],snippet:String(item.body??'').replace(/\n+$/,'')};
  });

  const computeKeys=new Set<string>();
  const findCompute=(children:Readonly<Record<string,SchemaNode>>)=>{
    for(const [name,node] of Object.entries(children)){
      if(node.kind==='compute') computeKeys.add(name);
      if(node.children) findCompute(node.children);
    }
  };
  findCompute(rootChildren);
  findCompute(anyItem);

  return {root,rootChildren,required,itemsKey,discriminator,variants,anyItem,groupNames,fieldList,namedFields,indexedFields,snippets,computeKeys};
}

function findKey(value:unknown,key:string):unknown{
  if(Array.isArray(value)){
    for(const item of value){const found=findKey(item,key);if(found!==undefined) return found;}
  }else if(isObject(value)){
    if(key in value) return value[key];
    for(const item of Object.values(value)){const found=findKey(item,key);if(found!==undefined) return found;}
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Messages

const messages={
  tooLarge:['Templates must be under 256 KB.','Шаблонът трябва да е под 256 KB.'],
  yaml:['YAML syntax: {detail}','Синтаксис на YAML: {detail}'],
  yamlWarning:['YAML: {detail}','YAML: {detail}'],
  alias:['YAML aliases are not supported. Repeat the values instead.','YAML псевдоними не се поддържат. Повторете стойностите.'],
  rootMap:['The template must be a YAML mapping with width, height and items or graph.','Шаблонът трябва да е YAML речник с width, height и items или graph.'],
  required:['Missing required property {key}.','Липсва задължителното свойство {key}.'],
  frameSize:['{key} must be an integer from {min} to {max}.','{key} трябва да е цяло число от {min} до {max}.'],
  nothing:['Add items or graph settings.','Добавете items или настройки за graph.'],
  type:['{key} must be {expected}.','{key} трябва да е {expected}.'],
  range:['{key} must be from {min} to {max}.','{key} трябва да е от {min} до {max}.'],
  integer:['{key} should be a whole number.','{key} трябва да е цяло число.'],
  color:['{key} is not a valid color. Use hex such as "#FFFFFF".','{key} не е валиден цвят. Използвайте hex, например "#FFFFFF".'],
  colorQuote:['Quote hex colors, for example "#FFFFFF". An unquoted # starts a comment.','Поставете hex цветовете в кавички, например "#FFFFFF". Знакът # без кавички започва коментар.'],
  enumValue:['{key} must be one of: {values}.','{key} трябва да е едно от: {values}.'],
  unknownKey:['Unknown property {key}. It is ignored.','Непознато свойство {key}. То се пренебрегва.'],
  wrongItemKey:['{key} is not used by {type} items.','{key} не се използва от елементи от тип {type}.'],
  tooManyItems:['Use up to {max} items.','Използвайте до {max} елемента.'],
  itemMap:['Each item must be a mapping that starts with type.','Всеки елемент трябва да е речник, започващ с type.'],
  itemType:['Choose an item type from {types}.','Изберете тип елемент от {types}.'],
  unknownField:['Unknown field {field}. The fallback is shown.','Непознато поле {field}. Показва се резервният текст.'],
  fieldIndex:['{field} is rarely reported. Logs usually provide indexes {range}.','{field} рядко се отчита. Логовете обикновено имат индекси {range}.'],
  noField:['Data item has no field or compute, so only the fallback is shown.','Елементът няма field или compute и показва само резервния текст.'],
  bothField:['compute replaces field. Remove one of them.','compute заменя field. Премахнете едното.'],
  computeFormat:['Format {format} is ignored. Use 0f to 8f or 02%.','Форматът {format} се пренебрегва. Използвайте от 0f до 8f или 02%.'],
  computeEmpty:['compute has no {field} placeholders.','compute няма заместители {поле}.'],
  missingPosition:['{key} is missing, so text is drawn at 0, 0.','Липсва {key} и текстът се рисува в 0, 0.'],
  missingText:['Text item has no text.','Текстовият елемент няма текст.'],
  outside:['{key} {value} is outside the {size} px frame.','{key} {value} е извън кадъра от {size} px.'],
  negative:['{key} below 0 is drawn at 0.','{key} под 0 се рисува в 0.'],
  graphIgnored:['graph is ignored because the template has items.','graph се пренебрегва, защото шаблонът има items.'],
  graphOutside:['The graph extends past the {size} px frame.','Графиката излиза извън кадъра от {size} px.'],
  fahrenheitOnly:['fahrenheit_precision only applies to temperature.','fahrenheit_precision се отнася само за температура.'],
  background:['Use a local image name or a direct HTTPS image URL without credentials.','Използвайте име на локално изображение или директен HTTPS адрес без потребителски данни.'],
  backgroundType:['Use a PNG, JPEG or WebP background.','Използвайте фон PNG, JPEG или WebP.'],
} satisfies Record<string,Text>;

const expected:Record<Kind,Text>={
  map:['a mapping','речник'],seq:['a list','списък'],int:['a whole number','цяло число'],number:['a number','число'],
  string:['text','текст'],color:['a color string','цвят като текст'],bool:['true or false','true или false'],enum:['one of the listed values','една от изброените стойности'],
  field:['a field name','име на поле'],compute:['text','текст'],image:['an image name or URL','име или адрес на изображение'],
};

const format=(language:Language,text:Text,values:Record<string,string|number>={})=>
  text[language==='bg'?1:0].replace(/\{(\w+)\}/g,(match,key:string)=>key in values?String(values[key]):match);

// ---------------------------------------------------------------------------
// Color syntax accepted by canvas fillStyle

const namedColors=new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse '+
  'chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen '+
  'darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray '+
  'dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred '+
  'indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey '+
  'lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon '+
  'mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue '+
  'mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred '+
  'papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna '+
  'silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow '+
  'yellowgreen transparent').split(' '));

export function isColor(value:string){
  const text=value.trim().toLowerCase();
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(text)||namedColors.has(text)||
    /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[-+.\d%a-z\s,/]+\)$/.test(text);
}

// ---------------------------------------------------------------------------
// Validation

type Context={cat:Catalog;language:Language;out:Diagnostic[];width?:number;height?:number;textLength:number};

const range=(node:{range?:[number,number,number]|null}|null|undefined,fallback:[number,number]):[number,number]=>{
  const r=node?.range;
  if(!r) return fallback;
  return r[1]>r[0]?[r[0],r[1]]:[r[0],Math.max(r[0],r[2])];
};

function report(ctx:Context,where:[number,number],severity:Diagnostic['severity'],text:Text,values?:Record<string,string|number>){
  const from=Math.max(0,Math.min(where[0],ctx.textLength));
  const to=Math.max(from,Math.min(where[1],ctx.textLength));
  ctx.out.push({from,to,severity,message:format(ctx.language,text,values)});
}

const keyName=(pair:Pair)=>isScalar(pair.key)?String(pair.key.value):'';
const isExtension=(key:string)=>/^x[-_]/i.test(key);

function pairRange(pair:Pair,fallback:[number,number]):[number,number]{
  return range(pair.key as YamlNode|null,range(pair.value as YamlNode|null,fallback));
}

/** Range for a node used when reporting a missing child: the parent key, or the first line of the mapping. */
function ownerRange(ctx:Context,owner:[number,number],text:string):[number,number]{
  const end=text.indexOf('\n',owner[0]);
  return [owner[0],Math.min(owner[1],end<0?ctx.textLength:end)];
}

function scalarValue(node:unknown){
  return isScalar(node)?node.value:undefined;
}

function checkScalar(ctx:Context,schema:SchemaNode,node:unknown,key:string,where:[number,number],source:string){
  if(!isScalar(node)){
    report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected[schema.kind])});
    return;
  }
  const value=node.value;
  switch(schema.kind){
  case 'int':
  case 'number':{
    if(typeof value!=='number'||!Number.isFinite(value)){
      report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected[schema.kind])});
      return;
    }
    if(schema.axis){
      if(value<0) report(ctx,where,'warning',messages.negative,{key});
      const size=schema.axis==='x'?ctx.width:ctx.height;
      if(size!==undefined&&value>=size) report(ctx,where,'warning',messages.outside,{key,value,size});
      return;
    }
    if(schema.min!==undefined&&schema.max!==undefined&&(value<schema.min||value>schema.max))
      report(ctx,where,'error',messages.range,{key,min:schema.min,max:schema.max});
    else if(schema.kind==='int'&&!Number.isInteger(value)) report(ctx,where,'warning',messages.integer,{key});
    return;
  }
  case 'bool':
    if(typeof value!=='boolean') report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.bool)});
    return;
  case 'enum':
    if(typeof value!=='string'||!schema.values!.includes(value))
      report(ctx,where,'error',messages.enumValue,{key,values:schema.values!.join(', ')});
    return;
  case 'color':
    if(value===null&&/#/.test(source.slice(where[0],source.indexOf('\n',where[0])<0?undefined:source.indexOf('\n',where[0])))){
      report(ctx,where,'error',messages.colorQuote);
      return;
    }
    if(typeof value!=='string') report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.color)});
    else if(!isColor(value)) report(ctx,where,'error',messages.color,{key});
    return;
  case 'image':{
    if(typeof value!=='string'){
      report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.image)});
      return;
    }
    let name:string;
    try{name=backgroundSource(value).background??'';}catch{
      report(ctx,where,'error',messages.background);
      return;
    }
    if(value&&!/\.(?:png|jpe?g|webp)$/i.test(name)&&!/^https:/i.test(value)) report(ctx,where,'warning',messages.backgroundType);
    return;
  }
  case 'field':
    if(typeof value!=='string'){
      report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.field)});
      return;
    }
    checkField(ctx,value,where);
    return;
  case 'compute':
    if(typeof value!=='string'){
      report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.compute)});
      return;
    }
    checkCompute(ctx,value,where);
    return;
  default:
    // Plain text accepts strings, and null where the schema allows it. Numbers and booleans would be dropped by the renderer.
    if(typeof value!=='string'&&!(value===null&&schema.nullable)) report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.string)});
  }
}

function checkField(ctx:Context,name:string,where:[number,number]){
  if(ctx.cat.namedFields.has(name)) return;
  for(const field of ctx.cat.indexedFields){
    const match=field.pattern.exec(name);
    if(!match) continue;
    const limit=field.common-1;
    if(Number(match[1])>limit) report(ctx,where,'warning',messages.fieldIndex,{field:name,range:`0–${limit}`});
    return;
  }
  report(ctx,where,'warning',messages.unknownField,{field:name});
}

function checkCompute(ctx:Context,expression:string,where:[number,number]){
  const parts=[...expression.matchAll(/\{([^}:]+)(?::([^}]+))?\}/g)];
  if(!parts.length) report(ctx,where,'warning',messages.computeEmpty);
  for(const part of parts){
    const name=part[1]??'', fmt=part[2];
    checkField(ctx,name,where);
    if(fmt&&!/^\d{0,2}%$/.test(fmt)&&!/^\d{1,2}f$/.test(fmt)) report(ctx,where,'warning',messages.computeFormat,{format:fmt});
  }
}

function checkMap(ctx:Context,schema:SchemaNode,node:unknown,key:string,where:[number,number],source:string,
  children:Readonly<Record<string,SchemaNode>>=schema.children??{},foreign?:{keys:Readonly<Record<string,SchemaNode>>;type:string}){
  if(!isMap(node)){
    report(ctx,where,'error',messages.type,{key,expected:format(ctx.language,expected.map)});
    return undefined;
  }
  const own=range(node,where);
  for(const [name,child] of Object.entries(children)){
    if(child.required&&!mapGet(node,name)) report(ctx,ownerRange(ctx,own,source),'error',messages.required,{key:name});
  }
  for(const pair of node.items){
    const name=keyName(pair);
    const at=pairRange(pair,own);
    const child=children[name];
    if(!child){
      if(foreign&&name in foreign.keys) report(ctx,at,'warning',messages.wrongItemKey,{key:name,type:foreign.type});
      else if(!isExtension(name)) report(ctx,at,'warning',messages.unknownKey,{key:name});
      continue;
    }
    checkNode(ctx,child,pair.value,name,range(pair.value as YamlNode|null,at),source);
  }
  return node;
}

function checkNode(ctx:Context,schema:SchemaNode,node:unknown,key:string,where:[number,number],source:string){
  if(schema.kind==='map') checkMap(ctx,schema,node,key,where,source);
  else checkScalar(ctx,schema,node,key,where,source);
}

function mapGet(map:YAMLMap,key:string){
  return map.items.find(pair=>keyName(pair)===key);
}

function checkItems(ctx:Context,pair:Pair,source:string){
  const {cat}=ctx;
  const where=range(pair.value as YamlNode|null,pairRange(pair,[0,0]));
  const node=pair.value;
  if(isScalar(node)&&node.value===null) return 0;
  if(!isSeq(node)){
    report(ctx,where,'error',messages.type,{key:cat.itemsKey,expected:format(ctx.language,expected.seq)});
    return 0;
  }
  const maxItems=cat.rootChildren[cat.itemsKey]?.maxItems;
  if(maxItems!==undefined&&node.items.length>maxItems) report(ctx,where,'error',messages.tooManyItems,{max:maxItems});
  const textItem=cat.variants.text??{}, dataItem=cat.variants.data??{};
  for(const item of node.items){
    const at=range(item as YamlNode,where);
    if(!isMap(item)){
      report(ctx,at,'error',messages.itemMap);
      continue;
    }
    const typePair=mapGet(item,cat.discriminator);
    const type=scalarValue(typePair?.value);
    const own=typeof type==='string'&&Object.hasOwn(cat.variants,type)?cat.variants[type]:undefined;
    if(!own){
      report(ctx,typePair?pairRange(typePair,at):ownerRange(ctx,at,source),'error',messages.itemType,{types:Object.keys(cat.variants).join(', ')});
      checkMap(ctx,cat.root,item,'item',at,source,cat.anyItem);
      continue;
    }
    const foreign=Object.fromEntries(Object.entries(cat.anyItem).filter(([name])=>!(name in own)));
    checkMap(ctx,cat.root,item,'item',at,source,own,{keys:foreign,type:String(type)});
    // Text and data have optional properties with useful fallback warnings.
    const first=ownerRange(ctx,at,source);
    if(own===textItem){
      if(!mapGet(item,'text')) report(ctx,first,'warning',messages.missingText);
      if(!mapGet(item,'position')) report(ctx,first,'warning',messages.missingPosition,{key:'position'});
      continue;
    }
    if(own!==dataItem) continue;
    const field=mapGet(item,'field'), compute=mapGet(item,'compute');
    if(!field&&!compute) report(ctx,first,'warning',messages.noField);
    else if(field&&compute) report(ctx,pairRange(field,first),'warning',messages.bothField);
    if(!mapGet(item,'data_position')) report(ctx,first,'warning',messages.missingPosition,{key:'data_position'});
    const label=mapGet(item,'label');
    if(label&&scalarValue(label.value)&&!mapGet(item,'label_position')) report(ctx,first,'warning',messages.missingPosition,{key:'label_position'});
    const fahrenheit=mapGet(item,'fahrenheit_precision');
    if(fahrenheit&&scalarValue(field?.value)!=='temperature') report(ctx,pairRange(fahrenheit,first),'warning',messages.fahrenheitOnly);
  }
  return node.items.length;
}

function checkGraphBounds(ctx:Context,graph:YAMLMap,where:[number,number]){
  const children=ctx.cat.rootChildren.graph?.children??{};
  const fallback=(children.position?.default??{}) as {x?:unknown;y?:unknown};
  const pos=mapGet(graph,'position')?.value;
  const x=isMap(pos)?scalarValue(mapGet(pos,'x')?.value):undefined;
  const y=isMap(pos)?scalarValue(mapGet(pos,'y')?.value):undefined;
  const w=scalarValue(mapGet(graph,'width')?.value), h=scalarValue(mapGet(graph,'height')?.value);
  const left=typeof x==='number'?x:Number(fallback.x??0), top=typeof y==='number'?y:Number(fallback.y??0);
  if(ctx.width!==undefined&&typeof w==='number'&&left+w>ctx.width) report(ctx,pairRange(mapGet(graph,'width')!,where),'warning',messages.graphOutside,{size:ctx.width});
  if(ctx.height!==undefined&&typeof h==='number'&&top+h>ctx.height) report(ctx,pairRange(mapGet(graph,'height')!,where),'warning',messages.graphOutside,{size:ctx.height});
  for(const [name,size] of [['width',ctx.width],['height',ctx.height]] as const){
    const pair=mapGet(graph,name), value=scalarValue(pair?.value), node=children[name];
    // Values the schema already rejects are reported once by the range check.
    if(pair&&size!==undefined&&typeof value==='number'&&value>size&&value<=(node?.max??Infinity))
      report(ctx,pairRange(pair,where),'error',messages.range,{key:name,min:node?.min??0,max:size});
  }
}

function parse(text:string){
  return parseDocument(text,{prettyErrors:false,uniqueKeys:true,keepSourceTokens:false});
}

function validate(cat:Catalog,text:string,language:Language):Diagnostic[]{
  const ctx:Context={cat,language,out:[],textLength:text.length};
  try{
    if(new TextEncoder().encode(text).length>maxTemplateBytes){
      report(ctx,[0,Math.min(text.length,1)],'error',messages.tooLarge);
      return ctx.out;
    }
    const doc=parse(text);
    for(const error of doc.errors) report(ctx,widen(text,error.pos),'error',messages.yaml,{detail:firstLine(error.message)});
    for(const warning of doc.warnings) report(ctx,widen(text,warning.pos),'warning',messages.yamlWarning,{detail:firstLine(warning.message)});
    visit(doc,{Alias(_,node){report(ctx,range(node,[0,0]),'error',messages.alias);}});
    // Semantic checks on a partially parsed document would only add misleading follow-on errors.
    if(!doc.errors.length) validateDocument(ctx,doc,text);
  }catch{
    // Never fail the editor for unexpected input. Diagnostics collected so far are still useful.
  }
  return ctx.out.sort((a,b)=>a.from-b.from||a.to-b.to);
}

function widen(text:string,pos:[number,number]):[number,number]{
  if(pos[1]>pos[0]) return pos;
  const start=Math.min(pos[0],text.length);
  if(start<text.length&&text[start]!=='\n') return [start,start+1];
  return start>0?[start-1,start]:[start,start];
}

const firstLine=(message:string)=>message.split('\n')[0].replace(/ at line \d+, column \d+:?$/,'');

function validateDocument(ctx:Context,doc:Document.Parsed,text:string){
  const {cat}=ctx;
  const contents=doc.contents;
  const firstLineRange:[number,number]=[0,Math.max(0,text.indexOf('\n')<0?text.length:text.indexOf('\n'))];
  if(!isMap(contents)){
    if(!doc.errors.length) report(ctx,contents?range(contents,firstLineRange):firstLineRange,'error',messages.rootMap);
    return;
  }
  const where=range(contents,firstLineRange);
  for(const name of cat.required){
    const pair=mapGet(contents,name);
    const schema=cat.rootChildren[name];
    if(!pair){
      report(ctx,firstLineRange,'error',messages.required,{key:name});
      continue;
    }
    const at=range(pair.value as YamlNode|null,pairRange(pair,where));
    if(schema?.kind!=='int'){
      if(schema) checkNode(ctx,schema,pair.value,name,at,text);
      continue;
    }
    // Frame dimensions: the generator rejects anything but an integer within range.
    const value=scalarValue(pair.value);
    const min=schema.min??-Infinity, max=schema.max??Infinity;
    if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>max)
      report(ctx,at,'error',messages.frameSize,{key:name,min,max});
    else if(name==='width'||name==='height') ctx[name]=value;
  }
  let itemCount=0;
  for(const pair of contents.items){
    const name=keyName(pair);
    const at=pairRange(pair,where);
    if(cat.required.includes(name)) continue;
    if(name===cat.itemsKey){
      itemCount=checkItems(ctx,pair,text);
      continue;
    }
    const schema=Object.hasOwn(cat.rootChildren,name)?cat.rootChildren[name]:undefined;
    if(!schema){
      if(!isExtension(name)) report(ctx,at,'warning',messages.unknownKey,{key:name});
      continue;
    }
    checkNode(ctx,schema,pair.value,name,range(pair.value as YamlNode|null,at),text);
  }
  const graphPair=mapGet(contents,'graph');
  const graph=graphPair?.value;
  const graphSettings=isMap(graph)&&graph.items.length>0;
  if(!itemCount&&!graphSettings) report(ctx,firstLineRange,'error',messages.nothing);
  if(graphPair&&isMap(graph)){
    if(itemCount&&graphSettings) report(ctx,pairRange(graphPair,where),'warning',messages.graphIgnored);
    else checkGraphBounds(ctx,graph,pairRange(graphPair,where));
  }
}

// ---------------------------------------------------------------------------
// Line structure helpers shared by completion and snippets

type Line={start:number;end:number;text:string};

function lines(text:string):Line[]{
  const out:Line[]=[];
  let start=0;
  for(;;){
    const end=text.indexOf('\n',start);
    const stop=end<0?text.length:end;
    out.push({start,end:stop,text:text.slice(start,stop).replace(/\r$/,'')});
    if(end<0) return out;
    start=end+1;
  }
}

type Shape={dashes:number[];col:number;key?:string;rest:string};

/** Describe a block line: dash columns, content column and an optional `key:` prefix. */
function shape(text:string):Shape{
  const dashes:number[]=[];
  let col=0;
  for(;;){
    while(text[col]===' ') col++;
    if(text[col]==='-'&&(text[col+1]===' '||col+1===text.length)){
      dashes.push(col);
      col++;
      continue;
    }
    break;
  }
  const rest=text.slice(col);
  const key=/^([^\s#:{}[\],&*!|>'"%@`-][^:#{}[\],]*?|"[^"]*"|'[^']*')\s*:(?:\s|$)/.exec(rest)?.[1];
  return {dashes,col,key:key?.replace(/^["']|["']$/g,''),rest};
}

const blank=(text:string)=>/^\s*(?:#.*)?$/.test(text);

type Frame={col:number;name:string};

/** Path of block mappings and sequences that contain a key at column `col` on line `index`. */
function blockPath(all:Line[],index:number,col:number,dashes:number[]):string[]{
  const stack:Frame[]=[];
  const push=(frame:Frame)=>{
    while(stack.length){
      const top=stack.at(-1)!;
      // A sequence may sit at the same indent as its parent key.
      if(frame.name==='[]'&&top.name!=='[]'&&top.col===frame.col) break;
      if(top.col>=frame.col) stack.pop();
      else break;
    }
    stack.push(frame);
  };
  for(let i=0;i<index;i++){
    const line=all[i].text;
    if(blank(line)) continue;
    const s=shape(line);
    for(const dash of s.dashes) push({col:dash,name:'[]'});
    if(s.key!==undefined) push({col:s.col,name:s.key});
    else if(!s.dashes.length) push({col:s.col,name:'?'});
  }
  for(const dash of dashes) push({col:dash,name:'[]'});
  push({col,name:'\0'});
  stack.pop();
  return stack.map(frame=>frame.name);
}

function schemaAt(cat:Catalog,path:string[],itemType?:string):{node?:SchemaNode;children?:Readonly<Record<string,SchemaNode>>}{
  let node:SchemaNode=cat.root;
  let children:Readonly<Record<string,SchemaNode>>|undefined=cat.rootChildren;
  for(let i=0;i<path.length;i++){
    const part=path[i];
    if(part==='[]'){
      if(path[i-1]!==cat.itemsKey||i!==1) return {};
      children=itemType!==undefined&&Object.hasOwn(cat.variants,itemType)?cat.variants[itemType]:cat.anyItem;
      node={kind:'map',help:['',''],example:'',group:cat.rootChildren[cat.itemsKey].group,children};
      continue;
    }
    if(part===cat.itemsKey&&i===0){
      node=cat.rootChildren[cat.itemsKey];
      children=undefined;
      continue;
    }
    const next:SchemaNode|undefined=children&&Object.hasOwn(children,part)?children[part]:undefined;
    if(!next) return {};
    node=next;
    children=next.children;
  }
  return {node,children};
}

/** Keys already present in the mapping that holds line `index` at column `col`. */
function siblingKeys(all:Line[],index:number,col:number,startsItem:boolean){
  const keys=new Set<string>();
  if(!startsItem){
    for(let i=index-1;i>=0;i--){
      if(blank(all[i].text)) continue;
      const s=shape(all[i].text);
      if(s.col<col) break;
      if(s.col===col&&s.key!==undefined) keys.add(s.key);
      if(s.col===col&&s.dashes.length) break;
    }
  }
  for(let i=index+1;i<all.length;i++){
    if(blank(all[i].text)) continue;
    const s=shape(all[i].text);
    if(s.dashes.length&&s.dashes[0]<col) break;
    if(s.col<col) break;
    if(s.col===col&&s.key!==undefined) keys.add(s.key);
  }
  return keys;
}

/** Item type for the sequence item that contains line `index`. */
function itemTypeAt(cat:Catalog,all:Line[],index:number,col:number){
  const find=(s:Shape)=>s.col===col&&s.key===cat.discriminator?/^[^:]*:\s*["']?(\w+)/.exec(s.rest)?.[1]:undefined;
  const here=shape(all[index].text);
  if(here.dashes.length&&here.col===col){
    const t=find(here);
    if(t) return t;
  }else{
    for(let i=index-1;i>=0;i--){
      if(blank(all[i].text)) continue;
      const s=shape(all[i].text);
      if(s.col<col) break;
      const t=find(s);
      if(t) return t;
      if(s.dashes.length) break;
    }
  }
  for(let i=index+1;i<all.length;i++){
    if(blank(all[i].text)) continue;
    const s=shape(all[i].text);
    if(s.col<col||s.dashes.length&&s.col===col) break;
    const t=find(s);
    if(t) return t;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Completion

const short=(text:Text,language:Language)=>text[language==='bg'?1:0];

function keyOption(name:string,node:SchemaNode,language:Language,indent:number,flow:boolean,hasColon:boolean):Completion{
  if(hasColon) return {label:name,apply:name,detail:short(node.help,language)};
  let apply=name+': ';
  if(!flow){
    if(node.applyValue) apply=name+': '+node.applyValue;
    else if(node.kind==='map') apply=name+':\n'+' '.repeat(indent+2);
    else if(node.kind==='seq') apply=name+':\n'+' '.repeat(indent+2)+'- ';
  }
  return {label:name,apply,detail:short(node.help,language)};
}

const fieldOptions=(cat:Catalog,language:Language)=>cat.fieldList.map(f=>({label:f.name,apply:f.name,detail:short(f.help,language)}));

function valueOptions(cat:Catalog,node:SchemaNode,language:Language,quoted:boolean):Completion[]{
  if(node.kind==='field') return fieldOptions(cat,language);
  if(node.kind==='enum'||node.kind==='bool'){
    return node.values!.map(value=>{
      const needsQuote=!quoted&&/[:#]/.test(value);
      return {label:value,apply:needsQuote?`"${value}"`:value,detail:node.valueHelp?.[value]?short(node.valueHelp[value],language):short(node.help,language)};
    });
  }
  return [];
}

const wordChar=/[\w[\]-]/;

function complete(cat:Catalog,text:string,pos:number,language:Language):CompletionResult|null{
  const all=lines(text);
  let index=all.findIndex(line=>pos>=line.start&&pos<=line.end);
  if(index<0) index=all.length-1;
  const line=all[index];
  const before=line.text.slice(0,pos-line.start);
  const after=line.text.slice(pos-line.start);
  if(inComment(before)) return null;
  let tokenStart=pos;
  while(tokenStart>line.start&&wordChar.test(text[tokenStart-1])) tokenStart--;
  let tokenEnd=pos;
  while(tokenEnd<line.end&&wordChar.test(text[tokenEnd])) tokenEnd++;
  const restAfter=text.slice(tokenEnd,line.end);

  // Inside a flow mapping on this line, for example `label_position: { x: 1, | }`.
  const flow=openFlow(before);
  const s=shape(line.text);
  const startsItem=s.dashes.length>0;

  if(flow){
    const parentPath=blockPath(all,index,s.col,s.dashes);
    const itemType=itemTypeAt(cat,all,index,s.col);
    const path=[...parentPath,...flow.keys];
    const segment=before.slice(flow.at+1);
    const valueMatch=/(?:^|,)\s*([\w-]+)\s*:\s*["']?([\w[\]-]*)$/.exec(segment);
    if(valueMatch){
      const node=schemaAt(cat,[...path,valueMatch[1]],itemType).node;
      if(!node) return null;
      const quoted=/["'][\w[\]-]*$/.test(segment);
      const options=valueOptions(cat,node,language,quoted);
      return options.length?{from:tokenStart,to:tokenEnd,options}:null;
    }
    if(!/(?:^|,)\s*[\w-]*$/.test(segment)) return null;
    const {children}=schemaAt(cat,path,itemType);
    if(!children) return null;
    const present=new Set([...segment.matchAll(/([\w-]+)\s*:/g)].map(m=>m[1]));
    for(const m of after.matchAll(/([\w-]+)\s*:/g)) present.add(m[1]);
    const current=text.slice(tokenStart,tokenEnd);
    const hasColon=/^\s*:/.test(restAfter);
    const options=Object.entries(children).filter(([k])=>!present.has(k)||k===current&&hasColon)
      .map(([k,node])=>keyOption(k,node,language,0,true,hasColon));
    return options.length?{from:tokenStart,to:tokenEnd,options}:null;
  }

  // Value position on a block line: `key: partial`.
  const valueMatch=/^(\s*(?:-\s+)*)([^\s#:{}[\],][^:#{}[\],]*?)\s*:\s+(["']?)([\w[\]-]*)$/.exec(before);
  if(valueMatch){
    const key=valueMatch[2];
    const itemType=itemTypeAt(cat,all,index,s.col);
    const path=blockPath(all,index,s.col,s.dashes);
    const node=schemaAt(cat,[...path,key],itemType).node;
    if(!node) return null;
    if(node.kind==='compute') return null;
    const options=valueOptions(cat,node,language,Boolean(valueMatch[3]));
    return options.length?{from:tokenStart,to:tokenEnd,options}:null;
  }

  // Placeholder inside a compute string: `compute: "{fract|`.
  const computeMatch=/^\s*(?:-\s+)*([\w-]+)\s*:\s*["']?[^#]*\{([\w[\]]*)$/.exec(before);
  // Any key the schema declares as a compute expression qualifies, even while the surrounding block is incomplete.
  if(computeMatch&&cat.computeKeys.has(computeMatch[1])){
    return {from:pos-computeMatch[2].length,to:tokenEnd,options:fieldOptions(cat,language)};
  }

  // Key position: only indentation, optional dashes and a partial key before the cursor.
  const keyMatch=/^(\s*(?:-\s+)*)([\w-]*)$/.exec(before);
  if(!keyMatch) return null;
  const col=keyMatch[1].length;
  const dashes=startsItem?s.dashes.filter(d=>d<col):[];
  const path=blockPath(all,index,col,dashes);
  const hasColon=/^\s*:/.test(restAfter);
  const current=text.slice(tokenStart,tokenEnd);
  const target=schemaAt(cat,path,itemTypeAt(cat,all,index,col));
  if(target.node?.kind==='seq'){
    // Inside `items:` before any item content: offer new items.
    if(hasColon) return null;
    const prefix=dashes.length?'':'- ';
    const itemIndent=col+(dashes.length?0:2);
    const typeNode=cat.anyItem[cat.discriminator];
    const options=Object.keys(cat.variants).map(type=>{
      // Start each item with its first property after the discriminator.
      const next=Object.keys(cat.variants[type]).find(name=>name!==cat.discriminator);
      return {
        label:`${prefix}${cat.discriminator}: ${type}`,
        apply:`${prefix}${cat.discriminator}: ${type}`+(next?`\n${' '.repeat(itemIndent)}${next}: `:''),
        detail:typeNode?.valueHelp?.[type]?short(typeNode.valueHelp[type],language):'',
      };
    });
    return {from:tokenStart,to:tokenEnd,options};
  }
  if(!target.children) return null;
  const present=siblingKeys(all,index,col,startsItem&&dashes.length>0);
  const options=Object.entries(target.children)
    .filter(([k])=>!present.has(k)||k===current&&hasColon)
    .map(([k,node])=>keyOption(k,node,language,col,false,hasColon));
  return options.length?{from:tokenStart,to:tokenEnd,options}:null;
}

function inComment(before:string){
  let quote='';
  for(let i=0;i<before.length;i++){
    const c=before[i];
    if(quote){
      if(c===quote) quote='';
      continue;
    }
    if(c==='"'||c==="'") quote=c;
    else if(c==='#'&&(i===0||/\s/.test(before[i-1]))) return true;
  }
  return false;
}

/** Locate the innermost unclosed `{` on the line and the flow keys that lead to it. */
function openFlow(before:string):{at:number;keys:string[]}|null{
  const stack:number[]=[];
  let quote='';
  for(let i=0;i<before.length;i++){
    const c=before[i];
    if(quote){
      if(c===quote) quote='';
      continue;
    }
    if(c==='"'||c==="'") quote=c;
    else if(c==='{') stack.push(i);
    else if(c==='}') stack.pop();
  }
  if(!stack.length||quote) return null;
  const keys:string[]=[];
  for(const at of stack){
    const key=/([\w-]+)\s*:\s*$/.exec(before.slice(0,at))?.[1];
    if(!key) return null;
    keys.push(key);
  }
  return {at:stack.at(-1)!,keys};
}

// ---------------------------------------------------------------------------
// Reference

function groupName(cat:Catalog,group:string,language:Language){
  const name=cat.groupNames[group];
  return name?short(name,language):group;
}

function collect(cat:Catalog,node:SchemaNode,path:string,language:Language,out:ReferenceEntry[]){
  for(const [name,child] of Object.entries(node.children??{})){
    const key=path?`${path}.${name}`:name;
    out.push({key,description:short(child.help,language),example:child.example,group:groupName(cat,child.group,language)});
    if(child.kind==='map') collect(cat,child,key,language,out);
  }
}

function reference(cat:Catalog,language:Language):ReferenceEntry[]{
  const out:ReferenceEntry[]=[];
  // Root properties first, then item properties and data fields, then the profile graph and snippets.
  const rootOnly:SchemaNode={...cat.root,children:Object.fromEntries(Object.entries(cat.rootChildren).filter(([k])=>k!=='graph'))};
  collect(cat,rootOnly,'',language,out);
  const items=cat.rootChildren[cat.itemsKey];
  for(const [name,node] of Object.entries(cat.anyItem)){
    const key=`${cat.itemsKey}[].${name}`;
    out.push({key,description:short(node.help,language),example:node.example,group:groupName(cat,items?.group??'items',language)});
    if(node.kind==='map') collect(cat,node,key,language,out);
  }
  for(const field of cat.fieldList){
    out.push({key:field.name,description:short(field.help,language),example:`field: ${field.name}`,group:groupName(cat,'fields',language)});
  }
  const graph=cat.rootChildren.graph;
  if(graph){
    out.push({key:'graph',description:short(graph.help,language),example:graph.example,group:groupName(cat,graph.group,language)});
    collect(cat,graph,'graph',language,out);
  }
  for(const item of cat.snippets){
    out.push({key:short(item.key,language),description:short(item.help,language),example:item.snippet,group:groupName(cat,'snippets',language),snippet:item.snippet});
  }
  return out;
}

// ---------------------------------------------------------------------------
// Snippet insertion

const indentLines=(snippet:string,indent:number)=>snippet.split('\n').map(line=>line?' '.repeat(indent)+line:line).join('\n');

const columnOf=(text:string,offset:number)=>offset-(text.lastIndexOf('\n',offset-1)+1);

function lineEndAt(text:string,offset:number){
  const end=text.indexOf('\n',offset);
  return end<0?text.length:end;
}

/** End offset of the last non-blank content belonging to a node, before trailing newlines. */
function contentEnd(text:string,end:number){
  let at=Math.min(end,text.length);
  while(at>0&&/\s/.test(text[at-1])) at--;
  return at;
}

/** Where a snippet's first key belongs: [] for root, [section] for a root mapping such as graph. */
function snippetParent(cat:Catalog,key:string):string[]|null{
  if(Object.hasOwn(cat.rootChildren,key)) return [];
  for(const [name,node] of Object.entries(cat.rootChildren)){
    if(node.kind==='map'&&node.children&&Object.hasOwn(node.children,key)) return [name];
  }
  return null;
}

function appendAtEnd(text:string,block:string):SnippetChange{
  const end=contentEnd(text,text.length);
  const prefix=end===0?'':'\n';
  // Replace trailing whitespace so the result keeps a single trailing newline.
  return {from:end,to:text.length,insert:prefix+block+'\n'};
}

function snippetChange(cat:Catalog,text:string,pos:number,snippet:string):SnippetChange|null{
  if(!snippet.trim()) return null;
  const doc=parse(text);
  if(doc.errors.length) return null;
  const contents=doc.contents;
  const empty=contents===null||isScalar(contents)&&contents.value===null;
  if(!empty&&!isMap(contents)) return null;
  const map=isMap(contents)?contents:undefined;

  if(/^-\s/.test(snippet)){
    const itemsKey=cat.itemsKey;
    const items=map?mapGet(map,itemsKey):undefined;
    if(!items) return appendAtEnd(text,itemsKey+':\n'+indentLines(snippet,2));
    const seq=items.value;
    if(isScalar(seq)&&seq.value===null){
      const keyEnd=range(items.key as YamlNode,[0,0])[1];
      const lineEnd=lineEndAt(text,keyEnd);
      const after=text.slice(keyEnd,lineEnd);
      if(!/^\s*:\s*(?:#.*)?$/.test(after)) return null;
      const indent=columnOf(text,range(items.key as YamlNode,[0,0])[0])+2;
      return {from:lineEnd,to:lineEnd,insert:'\n'+indentLines(snippet,indent)};
    }
    if(!isSeq(seq)) return null;
    if(seq.flow){
      if(seq.items.length) return null;
      const [from,to]=range(seq,[0,0]);
      const indent=columnOf(text,range(items.key as YamlNode,[0,0])[0])+2;
      return {from,to,insert:'\n'+indentLines(snippet,indent)};
    }
    if(!seq.items.length) return null;
    const firstStart=range(seq.items[0] as YamlNode,[0,0])[0];
    const dash=text.lastIndexOf('-',firstStart);
    if(dash<0) return null;
    const indent=columnOf(text,dash);
    // Insert after the item that holds the cursor, otherwise after the last item.
    let target=seq.items.at(-1) as YamlNode;
    for(const item of seq.items){
      const r=(item as YamlNode).range;
      if(!r) continue;
      const itemDash=text.lastIndexOf('-',r[0]);
      if(pos>=lineStart(text,itemDash)&&pos<=r[2]) target=item as YamlNode;
    }
    const end=contentEnd(text,target.range?target.range[1]:text.length);
    const at=lineEndAt(text,Math.max(0,end-1));
    return {from:at,to:at,insert:'\n'+indentLines(snippet,indent)};
  }

  const key=shape(snippet.split('\n')[0]).key;
  if(!key) return null;
  const parentPath=snippetParent(cat,key);
  if(!parentPath) return null;
  if(!parentPath.length){
    if(map&&mapGet(map,key)) return null;
    return appendAtEnd(text,snippet);
  }
  const parentPair=map?mapGet(map,parentPath[0]):undefined;
  if(!parentPair){
    return appendAtEnd(text,parentPath[0]+':\n'+indentLines(snippet,2));
  }
  const parent=parentPair.value;
  if(isScalar(parent)&&parent.value===null){
    const keyRange=range(parentPair.key as YamlNode,[0,0]);
    const lineEnd=lineEndAt(text,keyRange[1]);
    if(!/^\s*:\s*(?:#.*)?$/.test(text.slice(keyRange[1],lineEnd))) return null;
    return {from:lineEnd,to:lineEnd,insert:'\n'+indentLines(snippet,columnOf(text,keyRange[0])+2)};
  }
  if(!isMap(parent)||parent.flow) return null;
  if(mapGet(parent,key)) return null;
  const firstKey=parent.items[0]?.key as YamlNode|undefined;
  if(!firstKey?.range) return null;
  const indent=columnOf(text,firstKey.range[0]);
  const last=parent.items.at(-1)!;
  const lastEnd=(last.value as YamlNode|null)?.range?.[1]??(last.key as YamlNode).range![1];
  const end=contentEnd(text,lastEnd);
  const at=lineEndAt(text,Math.max(0,end-1));
  return {from:at,to:at,insert:'\n'+indentLines(snippet,indent)};
}

const lineStart=(text:string,offset:number)=>text.lastIndexOf('\n',offset-1)+1;

// ---------------------------------------------------------------------------
// Public API

export type TemplateSchema={
  validateSource(text:string,language:Language):Diagnostic[];
  completeSource(text:string,pos:number,language:Language):CompletionResult|null;
  referenceEntries(language:Language):ReferenceEntry[];
  insertSnippet(text:string,pos:number,snippet:string):SnippetChange|null;
  dataFields:string[];
};

/**
 * Build validation, completion, reference and snippet helpers from schema sources.
 * Throws if the schema itself is malformed or uses a non-local $ref. Template input never throws.
 */
export function createTemplateSchema(sources:SchemaSources):TemplateSchema{
  const cat=compile(sources);
  return {
    validateSource:(text,language)=>validate(cat,text,language),
    completeSource(text,pos,language){
      try{
        return complete(cat,text,Math.max(0,Math.min(pos,text.length)),language);
      }catch{
        return null;
      }
    },
    referenceEntries:language=>reference(cat,language),
    insertSnippet(text,pos,snippet){
      try{
        return snippetChange(cat,text,Math.max(0,Math.min(pos,text.length)),snippet.replace(/\r\n/g,'\n').replace(/\n+$/,''));
      }catch{
        return null;
      }
    },
    dataFields:cat.fieldList.map(field=>field.name),
  };
}

/** The bundled schema sources, loaded with the editor chunk. */
export const templateSchemaSources:SchemaSources={schema:schemaYaml,bg:bgYaml,snippets:snippetsYaml};

const bundled=createTemplateSchema(templateSchemaSources);

/** Validate template source and return diagnostics ordered by position. */
export const validateSource=bundled.validateSource;
/** Suggest properties, data fields and enumerated values for the token at `pos`. */
export const completeSource=bundled.completeSource;
/** Searchable reference of every supported property, data field and snippet. */
export const referenceEntries=bundled.referenceEntries;
/**
 * Compute a single change that inserts a catalog snippet at a sensible indent.
 * Item snippets (`- type: …`) go after the item at `pos`, or at the end of items.
 * Section snippets go into their parent mapping. Returns null when the document cannot take the snippet.
 */
export const insertSnippet=bundled.insertSnippet;
/** Exposed for tests and the reference panel: every field name the renderer understands. */
export const dataFields=bundled.dataFields;
