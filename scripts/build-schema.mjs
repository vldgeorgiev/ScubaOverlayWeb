// Writes the portable JSON Schema generated from src/schema/template.schema.yaml.
// Usage: node scripts/build-schema.mjs [output path, default dist/template.schema.json]
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseDocument} from 'yaml';

const rootDir=fileURLToPath(new URL('..',import.meta.url));
export const schemaSourcePath=resolve(rootDir,'src/schema/template.schema.yaml');

/** Parse the YAML schema strictly and check that every $ref is a resolvable local pointer. */
export function schemaFromYaml(source){
  const doc=parseDocument(source,{uniqueKeys:true,prettyErrors:false});
  if(doc.errors.length) throw Error('template.schema.yaml: '+doc.errors[0].message);
  if(doc.warnings.length) throw Error('template.schema.yaml: '+doc.warnings[0].message);
  const schema=doc.toJS({maxAliasCount:0});
  const visit=(value,path)=>{
    if(Array.isArray(value)) return value.forEach((item,i)=>visit(item,path+'/'+i));
    if(!value||typeof value!=='object') return;
    for(const [key,child] of Object.entries(value)){
      if(key==='$ref'){
        if(typeof child!=='string'||!child.startsWith('#/')) throw Error(`Non-local $ref at ${path}: ${child}`);
        let target=schema;
        for(const part of child.slice(2).split('/')) target=target?.[part.replace(/~1/g,'/').replace(/~0/g,'~')];
        if(!target||typeof target!=='object') throw Error(`Unresolved $ref at ${path}: ${child}`);
      }
      visit(child,path+'/'+key);
    }
  };
  visit(schema,'#');
  if(schema.$schema!=='https://json-schema.org/draft/2020-12/schema') throw Error('template.schema.yaml must declare draft 2020-12.');
  return schema;
}

/** Stable, readable JSON text for the schema. */
export const schemaJson=source=>JSON.stringify(schemaFromYaml(source),null,2)+'\n';

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const output=resolve(rootDir,process.argv[2]??'dist/template.schema.json');
  const json=schemaJson(await readFile(schemaSourcePath,'utf8'));
  await mkdir(dirname(output),{recursive:true});
  await writeFile(output,json);
  console.log('wrote '+output.slice(rootDir.length));
}
