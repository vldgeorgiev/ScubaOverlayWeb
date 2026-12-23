// Browser-level checks for editing, persistence and portable templates.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {unzipSync,strFromU8,zipSync,strToU8} from 'fflate';
import {devices} from 'playwright-core';

const host='https://images.example.test/';
const perdixSource=await readFile('src/templates/shearwater-perdix-ai-oc-tech.yaml','utf8');
const simpleSource=await readFile('src/templates/profile-simple.yaml','utf8');
const perdixPng=await readFile('src/templates/shearwater-perdix.png');
const presetFiles={
  'perdix-3-rec':'shearwater-perdix-3-rec.yaml',
  'perdix-oc':'shearwater-perdix-ai-oc-tech.yaml','perdix-cc':'shearwater-perdix-ai-cc-tech.yaml','symbios-oc':'halcyon-symbios-oc.yaml',
  'nerd-2-ccr':'shearwater-nerd-2-ccr.yaml','profile-simple':'profile-simple.yaml','profile-full':'profile-full.yaml',
};

const base=(label,x,extra='')=>[
  '# Editor smoke template',
  'template_name: editor-smoke  # keep this comment',
  'width: 320',
  'height: 200',
  'background_color: "#203040"',
  'items:',
  '  - type: text',
  '    text: '+label,
  '    position: {x: '+x+', y: 60}',
  '    font: {size: 28, color: "#ffffff"}',
  'unknown_key: preserved',
].join('\n')+'\n'+extra;

const yamlFile=(name,text)=>({name,mimeType:'text/yaml',buffer:Buffer.from(text)});
const zipFile=(name,bytes)=>({name,mimeType:'application/zip',buffer:Buffer.from(bytes)});
// The draft lives in CodeMirror. Read it through the editor view, which also covers lines outside the viewport.
const textOf=page=>page.evaluate(async()=>{
  const {editorText}=await import('/src/code-editor.ts');
  return editorText(document.querySelector('#editorYaml'));
});
async function waitText(page,text,message='editor text') {
  const deadline=Date.now()+15000;
  let current;
  while(Date.now()<deadline){
    current=await textOf(page);
    if(current===text) return;
    await page.waitForTimeout(50);
  }
  assert.equal(current,text,message);
}
const code=page=>page.locator('#editorYaml .cm-content');
const mod='ControlOrMeta';
// Replace the whole document with the keyboard: select all, then type the text as one input.
async function typeAll(page,text) {
  await code(page).click();
  await page.keyboard.press(mod+'+A');
  if(text) await page.keyboard.insertText(text);
  else await page.keyboard.press('Delete');
  await waitText(page,text,'typed text should be the exact document');
}
// Put the cursor at the end of a 1-based line using only keyboard navigation.
async function cursorToLineEnd(page,line) {
  await code(page).click();
  await page.keyboard.press(mod+'+Home');
  for(let index=1;index<line;index++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
}
const issues=page=>page.locator('#editorIssueList li');
const editorFrame=page=>page.locator('#editorCanvas').evaluate(canvas=>canvas.toDataURL());
const flag=(page,name)=>page.locator('#editor').getAttribute('data-'+name);
const isDefault=async locator=>(await locator.getAttribute('data-default'))!==null;

async function rendered(page,previous) {
  await page.waitForFunction(previous=>{
    const editor=document.querySelector('#editor'), canvas=document.querySelector('#editorCanvas');
    return editor?.dataset.valid==='true'&&canvas?.dataset.state==='current'&&canvas.dataset.revision!==previous;
  },previous);
  return editorFrame(page);
}

async function edit(page,text) {
  const previous=await page.locator('#editorCanvas').getAttribute('data-revision');
  await typeAll(page,text);
  return rendered(page,previous);
}

async function invalid(page,text) {
  await typeAll(page,text);
  await page.locator('#editor[data-valid="false"]').waitFor({state:'attached'});
  await page.locator('#editorCanvas:not([data-state="current"])').waitFor({state:'attached'});
}

async function openEditor(page) {
  await page.locator('#editTemplate').click();
  await page.locator('#editor[data-ready="true"]').waitFor();
  assert.equal(await page.locator('.studio').isHidden(),true);
  assert.equal(await page.locator('#editorCanvas').count(),1);
}

// After a reload the editor may or may not reopen by itself; accept either.
async function reopen(page) {
  await page.locator('#editor[data-ready="true"]:not([hidden]), #editTemplate:not([disabled])').first().waitFor();
  if(await page.locator('#editor').isHidden()) await openEditor(page);
  else await page.locator('#editor[data-ready="true"]').waitFor();
}

async function closeEditor(page) {
  await page.locator('#editorClose').click();
  await page.locator('#editor').waitFor({state:'hidden'});
  await page.locator('.studio').waitFor();
  assert.equal(await page.locator('#editorCanvas').count(),0);
  assert.equal(await page.locator('canvas').count(),1);
  await page.waitForFunction(()=>document.activeElement?.id==='editTemplate');
}

async function choose(page,choice) {
  const dialog=page.locator('#editorDialog');
  await page.locator('#editorDialog[open]').waitFor();
  assert.ok((await page.locator('#editorDialogMessage').textContent()).trim());
  await dialog.locator('button[data-choice="'+choice+'"]').click();
  await dialog.waitFor({state:'hidden'});
}

async function download(page,trigger) {
  const [file]=await Promise.all([page.waitForEvent('download'),trigger()]);
  return {name:file.suggestedFilename(),bytes:await readFile(await file.path())};
}

async function drop(page,target,files) {
  const data=await page.evaluateHandle(files=>{
    const transfer=new DataTransfer();
    for(const {name,type,bytes} of files) transfer.items.add(new File([Uint8Array.from(bytes)],name,{type}));
    return transfer;
  },files.map(file=>({name:file.name,type:file.mimeType,bytes:[...file.buffer]})));
  try{
    await page.locator(target).dispatchEvent('dragover',{dataTransfer:data});
    await page.locator(target).dispatchEvent('drop',{dataTransfer:data});
  }finally{await data.dispose();}
}

function unzip(bytes) {
  assert.equal(Buffer.from(bytes.subarray(0,2)).toString(),'PK');
  return unzipSync(new Uint8Array(bytes));
}

const backgroundOf=yaml=>/^background_image:\s*["']?([^"'#\n]+?)["']?\s*(#.*)?$/m.exec(yaml)?.[1];

// Generator import via #yaml. Selecting a built-in first makes the switch to "custom" observable.
async function generatorImport(page,files,width) {
  await page.locator('#template').selectOption('profile-full');
  await page.locator('#yaml').setInputFiles(files);
  await page.waitForFunction(width=>document.querySelector('#template').value==='custom'
    &&document.querySelector('#overlayCanvas').width===width,width);
}

function generatorFrame(page,time) {
  return page.locator('#overlayCanvas').evaluate((canvas,time)=>{
    const seek=document.querySelector('#seek');
    seek.value=time;
    seek.dispatchEvent(new Event('input'));
    return canvas.toDataURL();
  },String(time));
}

async function scrub(page,time,previous) {
  await page.locator('#editorSeek').evaluate((seek,time)=>{
    seek.value=time;
    seek.dispatchEvent(new Event('input',{bubbles:true}));
    seek.dispatchEvent(new Event('change',{bubbles:true}));
  },String(time));
  if(previous!==undefined) await page.waitForFunction(previous=>document.querySelector('#editorCanvas').toDataURL()!==previous,previous);
  return editorFrame(page);
}

async function noOverflow(page,label) {
  const problems=await page.evaluate(()=>{
    const limit=innerWidth+1, bad=[];
    if(document.documentElement.scrollWidth>innerWidth) bad.push('document '+document.documentElement.scrollWidth);
    for(const element of document.querySelectorAll('#editor *, #editorDialog *')){
      // Long code lines scroll inside the editor instead of widening the page.
      const scroller=element.closest('.cm-scroller');
      if(scroller&&scroller!==element) continue;
      const rect=element.getBoundingClientRect();
      if(!rect.width||getComputedStyle(element).visibility==='hidden') continue;
      if(rect.left<-1||rect.right>limit) bad.push((element.id||element.tagName)+' '+Math.round(rect.left)+'..'+Math.round(rect.right));
    }
    return bad;
  });
  assert.deepEqual(problems,[],label+' should fit the viewport');
}

async function rejectInvalidArchives(page) {
  const valid=strToU8(base('Example',20));
  const cases=[
    {'../x.yaml':valid},
    {'x.yaml':valid,'X.YAML':valid},
    {'x.yaml':valid,'unexpected.txt':valid},
    {'x.yaml':new Uint8Array(256001)},
    {'x.yaml':strToU8(base('Remote',20,'background_image: '+host+'test.png'))},
  ];
  for(const entries of cases){
    const rejected=await page.evaluate(async bytes=>{
      const {readTemplateZip}=await import('/src/template-package.ts');
      const file=new File([new Uint8Array(bytes)],'bad.zip');
      return readTemplateZip(file,()=>false).then(()=>false,()=>true);
    },Array.from(zipSync(entries)));
    assert.ok(rejected,'Expected ZIP rejection for '+Object.keys(entries).join(', '));
  }
}

const completionLabels=page=>page.locator('.cm-tooltip-autocomplete .cm-completionLabel').allTextContents();

async function undoTo(page,text) {
  await code(page).click();
  for(let step=0;step<10&&await textOf(page)!==text;step++) await page.keyboard.press(mod+'+Z');
  await waitText(page,text,'undo should restore the earlier text');
}

// Runs on the unedited blank template and leaves its text unchanged.
async function completionAndSnippets(page) {
  const blank=await textOf(page);
  const lines=blank.split('\n');
  const lineOf=prefix=>lines.findIndex(line=>line.startsWith(prefix))+1;

  // Ctrl+Space at the top level offers missing properties only, and Enter replaces just the typed word.
  await code(page).click();
  await page.keyboard.press(mod+'+End');
  await page.keyboard.press('Control+Space');
  await page.locator('.cm-tooltip-autocomplete').waitFor();
  const topLevel=await completionLabels(page);
  assert.ok(topLevel.includes('units'),'top-level suggestions: '+topLevel);
  assert.ok(!topLevel.includes('width')&&!topLevel.includes('items'),'existing properties are not suggested again: '+topLevel);
  await page.keyboard.type('uni');
  await page.locator('.cm-tooltip-autocomplete .cm-completionLabel',{hasText:/^units$/}).waitFor();
  // CodeMirror ignores Enter briefly after the list changes, so pause like a person would.
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.locator('.cm-tooltip-autocomplete').waitFor({state:'detached'}).catch(()=>{});
  const completed=await textOf(page);
  assert.ok(completed.startsWith(blank),'completion must not change earlier text');
  assert.match(completed.slice(blank.length),/^units:/);
  assert.equal(completed.match(/^units:/gm).length,1);
  await page.keyboard.press('Escape');
  await undoTo(page,blank);

  // The touch-friendly button offers data fields after field: and replaces only that value.
  const fieldLine=lineOf('    field: depth');
  assert.ok(fieldLine>0);
  await cursorToLineEnd(page,fieldLine);
  for(let index=0;index<'depth'.length;index++) await page.keyboard.press('Backspace');
  await page.locator('#editorSuggest').click();
  await page.locator('.cm-tooltip-autocomplete .cm-completionLabel',{hasText:/^temperature$/}).click();
  await waitText(page,blank.replace('field: depth','field: temperature'),'only the field value should change');
  await page.locator('#editor[data-valid="true"]').waitFor({state:'attached'});
  await undoTo(page,blank);

  // Suggest explains when there is nothing to offer at the cursor.
  await cursorToLineEnd(page,1);
  await page.locator('#editorSuggest').click();
  await page.locator('#editorStatus').filter({hasText:/\S/}).waitFor();
  assert.equal(await page.locator('.cm-tooltip-autocomplete').count(),0);

  // The reference is searchable, copies examples and inserts snippets as one undoable change.
  await page.locator('#editorReference summary').click();
  const search=page.locator('#editorReferenceSearch');
  await search.fill('no-such-property-anywhere');
  await page.locator('#editorReferenceEmpty').waitFor();
  await search.fill('Temperature');
  const entry=page.locator('.reference-entry').filter({has:page.locator('h4 code',{hasText:/^Temperature$/})});
  await entry.waitFor();
  assert.ok((await entry.locator('p').textContent()).trim());
  assert.match(await entry.locator('pre').textContent(),/field: temperature/);
  await entry.locator('button[data-action="copy"]').click();
  await page.locator('#editorStatus').filter({hasText:/example|copy/i}).waitFor();
  await cursorToLineEnd(page,fieldLine);
  await entry.locator('button[data-action="insert"]').click();
  await page.waitForFunction(()=>/Temperature/.test(document.querySelector('#editorStatus')?.textContent??''));
  const inserted=await textOf(page);
  assert.notEqual(inserted,blank);
  assert.match(inserted,/^  - type: data\n    field: temperature$/m,'snippet should be indented as an item');
  assert.equal(inserted.match(/^items:/gm).length,1);
  await page.locator('#editor[data-valid="true"]').waitFor({state:'attached'});
  assert.equal(await page.evaluate(()=>Boolean(document.activeElement?.closest('#editorYaml'))),true);
  await page.keyboard.press(mod+'+Z');
  await waitText(page,blank,'a single undo removes the snippet');
  await page.locator('#editorReference summary').click();
  await page.locator('#editor[data-edited="false"]').waitFor({state:'attached'});
}

async function desktopFlow(browser,url) {
  const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'UTC',acceptDownloads:true});
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  const external=[], requested=[];
  page.on('request',request=>{
    const address=request.url();
    requested.push(address);
    if(!address.startsWith(url)&&!/^(data|blob):/.test(address)) external.push(address);
  });
  const editorModules=()=>requested.filter(address=>/codemirror|lezer|code-editor|template-schema|\/src\/editor\.ts/.test(address));
  let remote=0;
  await context.route(host+'**',route=>{
    remote++;
    return route.fulfill({contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:perdixPng});
  });
  try{
    await page.goto(url);
    assert.equal(await page.locator('canvas').count(),1);
    assert.equal(await page.locator('#overlayCanvas').count(),1);
    assert.equal(await page.locator('#editor').isHidden(),true);
    assert.equal(await page.locator('#template').inputValue(),'perdix-oc');

    // The code editor, its language support and the schema load only with the editor.
    await page.waitForLoadState('networkidle');
    assert.deepEqual(editorModules(),[],'the first page load must not fetch editor modules');
    await rejectInvalidArchives(page);
    assert.deepEqual(editorModules(),[]);
    // Opening copies the selected built-in exactly and falls back to the sample dive without a log.
    await openEditor(page);
    assert.ok(editorModules().some(address=>/codemirror/.test(address)),'opening the editor should load CodeMirror');
    assert.equal(await textOf(page),perdixSource);
    assert.equal(await page.locator('#editorYaml textarea').count(),0,'no hidden textarea stands in for the editor');
    assert.equal(await code(page).getAttribute('contenteditable'),'true');
    assert.equal(await code(page).getAttribute('aria-labelledby'),'editorYamlLabel');
    assert.equal(await issues(page).count(),0,'built-in templates have no problems');
    assert.equal(await flag(page,'edited'),'false');
    assert.equal(await flag(page,'valid'),'true');
    assert.ok((await page.locator('#editorName').textContent()).trim());
    assert.ok((await page.locator('#editorOrigin').textContent()).trim());
    await page.locator('#editorCanvas[data-state="current"]').waitFor({state:'attached'});
    assert.deepEqual(await page.locator('#editorCanvas').evaluate(c=>[c.width,c.height]),[750,600]);
    await page.locator('#editorPreviewStatus').filter({hasText:/sample dive/i}).waitFor();
    assert.equal(await page.locator('#overlayCanvas').isHidden(),true);
    await closeEditor(page);

    // Editor scrubbing must not move the generator's segment or time.
    await page.locator('#demo').click();
    await page.getByText('sample-dive.ssrf · 74:06').waitFor();
    await page.locator('#start').fill('10');
    await page.locator('#end').fill('12.5');
    const segment=()=>page.evaluate(()=>['#template','#start','#end','#duration','#seek'].map(id=>document.querySelector(id).value));
    const before=await segment();
    await openEditor(page);
    const early=await scrub(page,60);
    await scrub(page,2400,early);
    assert.ok((await page.locator('#editorTime').textContent()).trim());

    // Live updates for label text and position; undoing to the baseline clears the edited flag.
    const alpha=await edit(page,base('Alpha',20));
    assert.deepEqual(await page.locator('#editorCanvas').evaluate(c=>[c.width,c.height]),[320,200]);
    const bravo=await edit(page,base('Bravo',20));
    assert.notEqual(bravo,alpha);
    const moved=await edit(page,base('Bravo',140));
    assert.notEqual(moved,bravo);
    assert.equal(await flag(page,'edited'),'true');
    assert.ok(await page.locator('#editorEditState').isVisible());
    await edit(page,perdixSource);
    assert.equal(await flag(page,'edited'),'false');
    assert.equal(await edit(page,base('Bravo',140)),moved);
    assert.equal(await flag(page,'edited'),'true');

    // Line numbers and distinct colours for keys, strings, numbers and comments.
    await page.locator('#editorYaml .cm-lineNumbers .cm-gutterElement',{hasText:/^12$/}).waitFor();
    const colours=await page.evaluate(()=>{
      const spans=[...document.querySelectorAll('#editorYaml .cm-line span')];
      const colour=text=>{
        const span=spans.find(candidate=>candidate.textContent===text);
        return span?getComputedStyle(span).color:undefined;
      };
      return [colour('template_name'),colour('"#203040"'),colour('320'),colour('# Editor smoke template')];
    });
    assert.ok(colours.every(Boolean),'highlighted tokens: '+colours);
    assert.equal(new Set(colours).size,4,'keys, strings, numbers and comments use different colours');

    // Enter nests after a mapping key and lines up with list item content, without touching other lines.
    const bravoText=base('Bravo',140);
    await code(page).click();
    await page.keyboard.press(mod+'+End');
    await page.keyboard.type('extra:');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.keyboard.type('nested: 1');
    await page.keyboard.press('Escape');
    await waitText(page,bravoText+'extra:\n  nested: 1','Enter should indent below a mapping key');
    await cursorToLineEnd(page,7);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.keyboard.type('label: Hi');
    await page.keyboard.press('Escape');
    const lines=bravoText.split('\n');
    lines.splice(7,0,'    label: Hi');
    await waitText(page,lines.join('\n')+'extra:\n  nested: 1','Enter should line up with the list item content');
    // Tab leaves the editor for the next control instead of inserting text.
    const beforeTab=await textOf(page);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>Boolean(document.activeElement?.closest('#editorYaml'))),false,'Tab should move focus out of the editor');
    assert.equal(await textOf(page),beforeTab);
    // Undo walks back through the typing to the previous document.
    await code(page).click();
    for(let step=0;step<20&&await textOf(page)!==bravoText;step++) await page.keyboard.press(mod+'+Z');
    await waitText(page,bravoText,'undo should restore the text before typing');
    await page.waitForFunction(previous=>{
      const canvas=document.querySelector('#editorCanvas');
      return canvas?.dataset.state==='current'&&canvas.toDataURL()===previous;
    },moved);

    // Invalid YAML hides the preview but remains downloadable without modification.
    const broken=base('Bravo',140)+'items: [unclosed\n';
    await invalid(page,broken);
    assert.match(await page.locator('#editorErrors').textContent(),/Line \d+, column \d+/);
    assert.equal(await page.locator('#editorErrors').isVisible(),true);
    assert.equal(await page.locator('#editorCanvas').isVisible(),false);
    assert.equal(await page.locator('#editorSeek').isVisible(),false);
    assert.equal(await page.locator('#editorApply').isDisabled(),true);
    assert.equal(await page.locator('#editorDownloadZip').isVisible(),false);
    const draft=await download(page,()=>page.locator('#editorDownloadYaml').click());
    assert.match(draft.name,/\.yaml$/);
    assert.equal(draft.bytes.toString('utf8'),broken);

    // Inline diagnostics: an underline, a gutter marker and a problem list entry that jumps to its line.
    await page.locator('#editorYaml .cm-lintRange-error').first().waitFor();
    await page.locator('#editorYaml .cm-lint-marker-error').first().waitFor();
    assert.equal(await code(page).getAttribute('aria-invalid'),'true');
    const problem=page.locator('#editorIssueList li[data-severity="error"]').first();
    const [,problemLine]=/Line (\d+), column \d+/.exec(await problem.textContent());
    assert.ok(Number(problemLine)>=11,'the syntax error should point near the unclosed list, not line '+problemLine);
    await problem.locator('button').click();
    await page.waitForFunction(line=>document.querySelector('#editorYaml .cm-lineNumbers .cm-activeLineGutter')?.textContent===line,problemLine);
    assert.equal(await page.evaluate(()=>Boolean(document.activeElement?.closest('#editorYaml'))),true,'jumping to a problem focuses the editor');
    await page.locator('#editorYaml .cm-lint-marker-error').first().hover();
    await page.locator('.cm-tooltip-lint').filter({hasText:/Line \d+, column \d+/}).waitFor();
    await page.mouse.move(0,0);

    // Reload immediately after typing restores the exact invalid text.
    const brokenAgain=broken+'  # still typing';
    assert.deepEqual(await segment(),before);
    await typeAll(page,brokenAgain);
    await page.reload();
    // Reloading deliberately clears the log and segment, independently of draft recovery.
    await page.locator('#demo').click();
    await page.getByText('sample-dive.ssrf · 74:06').waitFor();
    await page.locator('#start').fill('10');
    await page.locator('#end').fill('12.5');
    await reopen(page);
    assert.equal(await textOf(page),brokenAgain);
    assert.equal(await flag(page,'edited'),'true');
    await page.locator('#editor[data-valid="false"]').waitFor({state:'attached'});
    assert.notEqual(await page.locator('#editorCanvas').getAttribute('data-state'),'current');
    const charlie=await edit(page,base('Charlie',140));
    assert.notEqual(charlie,moved);
    assert.equal(await page.locator('#editorErrors').isVisible(),false);
    assert.equal(await page.locator('#editorCanvas').isVisible(),true);
    assert.equal(await page.locator('#editorApply').isDisabled(),false);
    // Correcting the YAML clears the error diagnostics.
    await page.locator('#editorYaml .cm-lintRange-error').waitFor({state:'detached'});
    assert.equal(await page.locator('#editorIssueList li[data-severity="error"]').count(),0);
    assert.equal(await code(page).getAttribute('aria-invalid'),'false');
    // Unknown keys warn but keep the preview and Apply available.
    await page.locator('#editorIssueList li[data-severity="warning"]',{hasText:/Line 11, column 1:/}).waitFor();
    assert.ok(await page.locator('#editorYaml .cm-lintRange-warning').count()>0);

    // Semantic errors point at the value and block the preview and Apply.
    const semantic=[
      [base('Charlie',140).replace('color: "#ffffff"','color: "#ggg"'),10,'malformed colour'],
      [base('Charlie',140).replace('type: text','type: bogus'),7,'unsupported item type'],
      [base('Charlie',140).replace('font: {size: 28','font: {size: "large"'),10,'invalid font size'],
      [base('Charlie',140).replace('width: 320\n',''),undefined,'missing width'],
    ];
    for(const [text,line,label] of semantic){
      const previous=await page.locator('#editorErrorMessage').textContent();
      await invalid(page,text);
      // Diagnostics follow the debounced analysis, so wait for this document's errors.
      await page.waitForFunction(previous=>{
        const message=document.querySelector('#editorErrorMessage')?.textContent;
        return message&&message!==previous;
      },previous);
      const first=page.locator('#editorIssueList li[data-severity="error"]').first();
      await first.waitFor();
      if(line) assert.match(await first.textContent(),new RegExp('Line '+line+', column \\d+'),label);
      assert.match(await page.locator('#editorErrors').textContent(),/Line \d+, column \d+/,label);
      assert.equal(await page.locator('#editorCanvas').isVisible(),false,label);
      assert.equal(await page.locator('#editorApply').isDisabled(),true,label);
      assert.ok(await page.locator('#editorYaml .cm-lintRange-error, #editorYaml .cm-lintPoint-error').count()>0,label);
    }
    assert.equal(await edit(page,base('Charlie',140)),charlie);
    await page.locator('#editorSaveState[data-state="saved"]').waitFor({state:'attached'});

    // Every replacement path warns on an edited draft; Cancel (the default) keeps everything.
    const kept=await textOf(page);
    const replacements=[
      ()=>page.locator('#editorSource').selectOption('profile-full'),
      ()=>page.locator('#editorSource').selectOption('blank'),
      ()=>page.locator('#editorReset').click(),
      ()=>page.locator('#editorFile').setInputFiles(yamlFile('other.yaml',base('Other',10))),
      ()=>drop(page,'#editorFileDrop',[yamlFile('dropped.yaml',base('Dropped',10))]),
    ];
    for(const [index,replace] of replacements.entries()){
      await replace();
      await page.locator('#editorDialog[open]').waitFor();
      if(index===0) assert.equal(await page.evaluate(()=>document.activeElement?.dataset.choice),'cancel');
      await choose(page,'cancel');
      assert.equal(await page.locator('#editorSource').inputValue(),'');
      assert.equal(await textOf(page),kept);
      assert.equal(await flag(page,'edited'),'true');
      assert.equal(await editorFrame(page),charlie);
    }
    const copy=await download(page,async()=>{
      await page.locator('#editorSource').selectOption('profile-full');
      await choose(page,'download');
    });
    assert.match(copy.name,/\.(ya?ml|zip)$/);
    assert.equal(await textOf(page),kept);
    assert.equal(await flag(page,'edited'),'true');

    // Draft vs active: generator keeps its template and segment until Apply.
    await closeEditor(page);
    assert.deepEqual(await segment(),before);
    assert.equal(await page.locator('#overlayCanvas').getAttribute('width'),'750');
    await openEditor(page);
    assert.equal(await textOf(page),kept);
    await page.locator('#editorApply').click();
    await page.waitForFunction(()=>document.querySelector('#template').value==='custom');
    await page.locator('#editor').waitFor({state:'hidden'});
    assert.equal(await page.locator('#overlayCanvas').getAttribute('width'),'320');
    assert.deepEqual((await segment()).slice(1,4),before.slice(1,4));
    const preview=await download(page,()=>page.locator('#png').click());
    assert.equal(preview.bytes.readUInt32BE(16),320);
    assert.equal(preview.bytes.readUInt32BE(20),200);
    await page.locator('#export').click();
    await page.getByText('Ready to save').waitFor();
    const active=await page.locator('#overlayCanvas').evaluate(c=>c.toDataURL());
    await openEditor(page);
    assert.equal(await flag(page,'edited'),'true','applying must not clear the edited warning');
    await edit(page,base('Delta',140));
    await closeEditor(page);
    assert.equal(await page.locator('#template').inputValue(),'custom');
    assert.equal(await page.locator('#overlayCanvas').evaluate(c=>c.toDataURL()),active);
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('#template').value==='custom'&&document.querySelector('#overlayCanvas').width===320);
    await reopen(page);
    assert.equal(await textOf(page),base('Delta',140));
    await closeEditor(page);

    // Applying over a different saved custom template warns; Cancel keeps it, Replace overwrites it.
    await page.getByText('Import a custom template').click();
    await generatorImport(page,yamlFile('other.yml','width: 240\nheight: 120\nitems:\n  - type: text\n    text: Other\n'),240);
    await openEditor(page);
    await page.locator('#editorApply').click();
    await choose(page,'cancel');
    await closeEditor(page);
    assert.equal(await page.locator('#overlayCanvas').getAttribute('width'),'240');
    await openEditor(page);
    await page.locator('#editorApply').click();
    await choose(page,'replace');
    await page.waitForFunction(()=>document.querySelector('#overlayCanvas').width===320);
    await page.locator('#editor').waitFor({state:'hidden'});
    await openEditor(page);

    // Built-in with a bundled image: YAML download stays exact YAML, ZIP is portable.
    await page.locator('#editorSource').selectOption('perdix-oc');
    await choose(page,'discard');
    await waitText(page,perdixSource);
    assert.equal(await flag(page,'edited'),'false');
    // Replacing the draft starts a new undo history.
    await code(page).click();
    await page.keyboard.press(mod+'+Z');
    await page.keyboard.press(mod+'+Z');
    assert.equal(await textOf(page),perdixSource,'undo must not cross into the replaced draft');
    assert.equal(await flag(page,'edited'),'false');
    // Every shipped template is free of errors and warnings.
    const presets=await page.locator('#editorSource option').evaluateAll(options=>options.map(option=>option.value).filter(value=>value&&value!=='blank'&&value!=='custom'));
    assert.deepEqual([...presets].sort(),Object.keys(presetFiles).sort());
    for(const preset of [...presets,'blank','perdix-oc']){
      await page.locator('#editorSource').selectOption(preset);
      if(preset==='blank') await page.waitForFunction(()=>document.querySelector('#editorName')?.textContent==='My overlay');
      else await waitText(page,await readFile('src/templates/'+presetFiles[preset],'utf8'),preset);
      await page.locator('#editor[data-edited="false"][data-valid="true"]').waitFor({state:'attached'});
      assert.equal(await issues(page).count(),0,preset+' should have no problems: '+await page.locator('#editorIssueList').textContent());
      assert.equal(await page.locator('#editorYaml .cm-lintRange-error, #editorYaml .cm-lintRange-warning').count(),0,preset);
    }
    await page.locator('#editorCanvas[data-state="current"]').waitFor({state:'attached'});
    const yaml=await download(page,()=>page.locator('#editorDownloadYaml').click());
    assert.match(yaml.name,/\.ya?ml$/);
    assert.equal(yaml.bytes.toString('utf8'),perdixSource);
    const zip=await download(page,()=>page.locator('#editorDownloadZip').click());
    assert.match(zip.name,/\.zip$/);
    const entries=unzip(zip.bytes);
    assert.deepEqual(Object.keys(entries).sort(),['NOTICE.txt','background.png','template.yaml']);
    assert.ok(strFromU8(entries['NOTICE.txt']).trim());
    assert.ok(Buffer.from(entries['background.png']).equals(perdixPng));
    const packaged=strFromU8(entries['template.yaml']);
    assert.equal(backgroundOf(packaged),'background.png');
    assert.match(packaged,/# bright green used where PNG is transparent/);
    assert.equal(packaged.replace(/^background_image:.*$/m,''),perdixSource.replace(/^background_image:.*$/m,''));
    assert.equal(await textOf(page),perdixSource,'downloads must not mutate the editor text');
    await closeEditor(page);

    // A built-in image resolves by filename from YAML alone, including the templates/ prefix.
    await generatorImport(page,yamlFile(yaml.name,yaml.bytes.toString('utf8')),750);
    const fromYaml=await generatorFrame(page,2400);
    // The ZIP opens in the generator with the same pixels as the built-in, without network.
    await generatorImport(page,zipFile('perdix-copy.zip',zip.bytes),750);
    const imported=await generatorFrame(page,2400);
    assert.equal(fromYaml,imported);
    await page.locator('#template').selectOption('perdix-oc');
    assert.equal(await generatorFrame(page,2400),imported);

    // ...and opens in the editor by drag and drop.
    await openEditor(page);
    await drop(page,'#editorFileDrop',[zipFile('perdix-copy.zip',zip.bytes)]);
    await waitText(page,packaged);
    assert.equal(await flag(page,'edited'),'false');
    await page.locator('#editorCanvas[data-state="current"]').waitFor({state:'attached'});
    assert.equal(await page.locator('#editorCanvas').getAttribute('width'),'750');
    assert.ok((await page.locator('#editorImageStatus').textContent()).trim());
    assert.equal(await page.locator('#editorDownloadZip').isVisible(),true);

    // A profile preset without an image downloads as YAML only and round-trips through both importers.
    await page.locator('#editorSource').selectOption('profile-simple');
    await waitText(page,simpleSource);
    await page.locator('#editorDownloadZip').waitFor({state:'hidden'});
    assert.equal(await isDefault(page.locator('#editorDownloadYaml')),true);
    const simple=await download(page,()=>page.locator('#editorDownloadYaml').click());
    assert.equal(simple.bytes.toString('utf8'),simpleSource);
    await page.locator('#editorFile').setInputFiles(yamlFile(simple.name,simple.bytes.toString('utf8')));
    await waitText(page,simpleSource);
    assert.equal(await flag(page,'edited'),'false');

    // A user-selected image becomes the default self-contained ZIP with the original bytes.
    await page.locator('#editorSource').selectOption('blank');
    await page.locator('#editor[data-valid="true"]').waitFor({state:'attached'});
    assert.match(await textOf(page),/depth/);
    await completionAndSnippets(page);
    const photo=Buffer.from(await page.evaluate(async()=>{
      const canvas=document.createElement('canvas');
      canvas.width=96;
      canvas.height=64;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#c04080';
      ctx.fillRect(0,0,96,64);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }));
    let revision=await page.locator('#editorCanvas').getAttribute('data-revision');
    await page.locator('#editorImage').setInputFiles({name:'my photo.png',mimeType:'image/png',buffer:photo});
    await rendered(page,revision);
    const withPhoto=await textOf(page);
    assert.ok(backgroundOf(withPhoto));
    await page.locator('#editorDownloadZip[data-default]').waitFor();
    await page.locator('#editorSaveState[data-state="saved"]').waitFor();
    await page.reload();
    await reopen(page);
    assert.equal(await textOf(page),withPhoto);
    await page.locator('#editorDownloadZip[data-default]').waitFor();
    const ownZip=await download(page,()=>page.locator('#editorDownloadZip').click());
    const own=unzip(ownZip.bytes);
    assert.deepEqual(Object.keys(own).sort(),['background.png','template.yaml']);
    assert.ok(Buffer.from(own['background.png']).equals(photo));
    assert.equal(backgroundOf(strFromU8(own['template.yaml'])),'background.png');
    assert.equal(await textOf(page),withPhoto);
    const width=await page.locator('#editorCanvas').evaluate(c=>c.width);
    await closeEditor(page);
    await generatorImport(page,zipFile(ownZip.name,ownZip.bytes),width);
    await openEditor(page);
    assert.equal(await textOf(page),withPhoto);
    await page.locator('#editorCanvas[data-state=current]').waitFor();
    revision=await page.locator('#editorCanvas').getAttribute('data-revision');
    await page.locator('#editorRemoveImage').click();
    await rendered(page,revision);
    assert.equal(backgroundOf(await textOf(page)),undefined);
    assert.equal(await page.locator('#editorDownloadZip').isVisible(),false);

    // Typing an HTTPS reference never fetches it, including after reload, until explicit approval.
    await invalid(page,base('Missing',20,'background_image: missing.png'));
    assert.match(await page.locator('#editorErrors').textContent(),/missing.png/);
    assert.equal(await page.locator('#editorCanvas').isVisible(),false);
    await edit(page,base('Remote',20));
    await code(page).click();
    await page.keyboard.press(mod+'+End');
    revision=await page.locator('#editorCanvas').getAttribute('data-revision');
    await page.keyboard.type('background_image: '+host+'typed.png');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await waitText(page,base('Remote',20)+'background_image: '+host+'typed.png\n');
    await page.locator('#editorErrors').waitFor();
    await page.locator('#editorIssueList li',{hasText:/images\.example\.test/}).waitFor();
    assert.equal(await page.locator('#editorCanvas').isVisible(),false);
    const typed=await textOf(page);
    assert.equal(remote,0);
    assert.ok((await page.locator('#editorImageStatus').textContent()).trim());
    assert.equal(await page.locator('#editorDownloadZip').isVisible(),false);
    const externalYaml=await download(page,()=>page.locator('#editorDownloadYaml').click());
    assert.equal(externalYaml.bytes.toString('utf8'),typed);
    await page.reload();
    await reopen(page);
    assert.equal(await textOf(page),typed);
    await page.locator('#editorCanvas').waitFor({state:'attached'});
    assert.equal(remote,0);
    await page.locator('#editorFetchImage').click();
    await page.locator('#editorDialog[open]').waitFor();
    assert.match(await page.locator('#editorDialogMessage').textContent(),/images\.example\.test/);
    await choose(page,'cancel');
    assert.equal(remote,0);
    await page.locator('#editorFetchImage').click();
    await choose(page,'approve');
    await page.locator('#editorDownloadZip').waitFor();
    assert.equal(remote,1);
    await page.locator('#editorCanvas').waitFor();
    assert.equal(await textOf(page),typed);
    const fetchedZip=await download(page,()=>page.locator('#editorDownloadZip').click());
    const fetched=unzip(fetchedZip.bytes);
    assert.ok(Buffer.from(fetched['background.png']).equals(perdixPng));
    assert.doesNotMatch(strFromU8(fetched['template.yaml']),/https:/);
    await closeEditor(page);
    await generatorImport(page,zipFile(fetchedZip.name,fetchedZip.bytes),320);
    assert.equal(remote,1,'importing a ZIP must not fetch');
    await page.reload();
    await reopen(page);
    await page.locator('#editorDownloadZip').waitFor();
    assert.equal(remote,1,'restoring an approved image must not refetch it');
    assert.deepEqual(external.filter(address=>!address.startsWith(host)),[]);
  }finally{await context.close();}
}

async function mobileFlow(browser,url,language) {
  const context=await browser.newContext({...devices['Pixel 7'],viewport:{width:320,height:640},timezoneId:'UTC',acceptDownloads:true});
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  try{
    await page.goto(url+(language==='bg'?'/?lang=bg':''));
    await openEditor(page);
    const fontSize=await code(page).evaluate(content=>parseFloat(getComputedStyle(content).fontSize));
    assert.ok(fontSize>=16,'editor text should be at least 16 px on phones');
    assert.ok(await page.locator('#editorYaml .cm-lineNumbers .cm-gutterElement',{hasText:/^1$/}).isVisible());
    assert.ok((await page.locator('#editorYaml').boundingBox()).height>=200,'the code area keeps a usable height');
    // The suggestion button works by touch and its list fits the phone.
    await code(page).tap();
    await page.keyboard.press(mod+'+End');
    await page.locator('#editorSuggest').tap();
    await page.locator('.cm-tooltip-autocomplete').waitFor();
    await noOverflow(page,language+' suggestions');    await page.keyboard.press('Escape');
    await page.locator('.cm-tooltip-autocomplete').waitFor({state:'detached'});
    // The reference panel is translated, searchable and fits the phone.
    const summary=page.locator('#editorReference summary');
    assert.equal((await summary.textContent()).trim(),language==='bg'?'Справочник за шаблоните':'Template reference');
    await summary.click();
    await page.locator('.reference-entry').first().waitFor();
    await page.locator('#editorReferenceSearch').fill('temperature');
    await page.locator('.reference-entry').first().waitFor();
    await noOverflow(page,language+' reference');    await summary.click();
    const toggle=page.locator('#editorPreviewToggle');
    assert.equal(await toggle.isVisible(),true);
    const expanded=await toggle.getAttribute('aria-expanded');
    await toggle.click();
    assert.notEqual(await toggle.getAttribute('aria-expanded'),expanded);
    const name='Extremely-long-template-name-without-any-breaks-'.repeat(4);
    await edit(page,base('Long',20).replace('editor-smoke',name));
    await page.waitForFunction(name=>document.querySelector('#editorName').textContent.includes(name.slice(0,30)),name);
    await noOverflow(page,language+' editor');
    await invalid(page,base('Long',20).replace('editor-smoke',name)+'items: [unclosed\n');
    await page.locator('#editorErrors').waitFor();
    await noOverflow(page,language+' invalid editor');    await page.locator('#editorSource').selectOption('blank');
    await page.locator('#editorDialog[open]').waitFor();
    await noOverflow(page,language+' dialog');
    await choose(page,'cancel');
    await closeEditor(page);
  }finally{await context.close();}
}

export async function editorSmoke(browser,url) {
  await desktopFlow(browser,url);
  await mobileFlow(browser,url,'en');
  await mobileFlow(browser,url,'bg');
  console.log('Template editor: CodeMirror editing, indentation, diagnostics, completions, snippets, reference, live preview, recovery, replacement warnings, apply, YAML/ZIP round-trips, remote approval, lazy loading and 320 px layout passed.');
}
