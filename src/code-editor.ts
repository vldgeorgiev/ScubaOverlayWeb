// CodeMirror wrapper for the template editor. Loaded only with the editor chunk.
import {autocompletion,completionKeymap,startCompletion,type CompletionContext,type CompletionResult} from '@codemirror/autocomplete';
import {defaultKeymap,history,historyKeymap,indentLess,indentMore} from '@codemirror/commands';
import {yaml} from '@codemirror/lang-yaml';
import {HighlightStyle,bracketMatching,indentUnit,syntaxHighlighting} from '@codemirror/language';
import {lintGutter,setDiagnostics,type Diagnostic} from '@codemirror/lint';
import {Compartment,EditorSelection,EditorState,type Extension} from '@codemirror/state';
import {EditorView,drawSelection,highlightActiveLine,highlightActiveLineGutter,keymap,lineNumbers,type Command} from '@codemirror/view';
import {tags} from '@lezer/highlight';

export type Issue={from:number;to:number;severity:'error'|'warning';message:string};
export type Completion={from:number;to:number;options:{label:string;apply:string;detail:string}[]};

export type CodeEditorOptions={
  parent:HTMLElement;
  text:string;
  attributes:Record<string,string>;
  /** Called after every document change made by typing, undo or a programmatic edit. */
  onChange:()=>void;
  complete:(text:string,pos:number)=>Completion|null;
};

const highlight=HighlightStyle.define([
  {tag:tags.definition(tags.propertyName),color:'var(--scuba-code-key, #7cc7ff)'},
  {tag:[tags.string,tags.special(tags.string)],color:'var(--scuba-code-string, #b6e48a)'},
  {tag:[tags.integer,tags.float,tags.number],color:'var(--scuba-code-number, #ffb86b)'},
  {tag:[tags.bool,tags.null],color:'var(--scuba-code-keyword, #e3a6ff)'},
  {tag:tags.lineComment,color:'var(--scuba-code-comment, #8aa1a9)',fontStyle:'italic'},
  {tag:[tags.separator,tags.punctuation,tags.squareBracket,tags.brace],color:'var(--scuba-muted, #aec2c8)'},
  {tag:[tags.labelName,tags.typeName,tags.meta],color:'var(--scuba-warning, #ffcb74)'},
]);

const theme=EditorView.theme({
  '&':{
    color:'var(--scuba-text, #e4f2f1)',
    backgroundColor:'var(--scuba-input, #0b1820)',
    border:'1px solid var(--scuba-control-border, #35515d)',
    borderRadius:'10px',
    fontSize:'16px',
  },
  '&.cm-focused':{outline:'2px solid var(--scuba-accent, #6bdbc9)',outlineOffset:'1px'},
  '.cm-scroller':{fontFamily:'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',lineHeight:'1.45',borderRadius:'10px'},
  '.cm-content':{padding:'10px 0',caretColor:'var(--scuba-accent, #6bdbc9)'},
  '.cm-line':{padding:'0 10px 0 6px'},
  '.cm-gutters':{
    backgroundColor:'var(--scuba-panel, #12232c)',
    color:'var(--scuba-muted, #aec2c8)',
    borderRight:'1px solid var(--scuba-border, #28434f)',
    borderRadius:'10px 0 0 10px',
  },
  '.cm-activeLine':{backgroundColor:'color-mix(in srgb, var(--scuba-accent, #6bdbc9) 7%, transparent)'},
  '.cm-activeLineGutter':{backgroundColor:'color-mix(in srgb, var(--scuba-accent, #6bdbc9) 14%, transparent)',color:'var(--scuba-text, #e4f2f1)'},
  '&.cm-focused .cm-cursor':{borderLeftColor:'var(--scuba-accent, #6bdbc9)',borderLeftWidth:'2px'},
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection':{backgroundColor:'color-mix(in srgb, var(--scuba-accent, #6bdbc9) 30%, transparent) !important'},
  '.cm-tooltip':{
    backgroundColor:'var(--scuba-panel, #12232c)',
    color:'var(--scuba-text, #e4f2f1)',
    border:'1px solid var(--scuba-control-border, #35515d)',
    borderRadius:'8px',
    maxWidth:'min(28rem, calc(100vw - 24px))',
    overflowWrap:'anywhere',
  },
  '.cm-tooltip-autocomplete > ul':{fontFamily:'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',maxHeight:'min(16em, 40dvh)',maxWidth:'100%'},
  // Descriptions wrap below the label so the list fits a phone.
  '.cm-tooltip-autocomplete > ul > li':{padding:'5px 8px !important',lineHeight:'1.4',whiteSpace:'normal',overflowWrap:'anywhere'},
  '.cm-tooltip-autocomplete > ul > li[aria-selected]':{backgroundColor:'var(--scuba-accent, #6bdbc9)',color:'var(--scuba-on-accent, #062520)'},
  '.cm-completionDetail':{display:'block',marginInlineStart:'0',fontStyle:'normal',fontFamily:'system-ui, sans-serif',fontSize:'.85em',opacity:'.85'},
  '.cm-diagnostic':{padding:'6px 10px',fontFamily:'system-ui, sans-serif'},
  '.cm-diagnostic-error':{borderLeftColor:'var(--scuba-danger, #ff8975)'},
  '.cm-diagnostic-warning':{borderLeftColor:'var(--scuba-warning, #ffcb74)'},
  '.cm-lintRange-error':{backgroundImage:'none',textDecoration:'underline wavy var(--scuba-danger, #ff8975)',textUnderlineOffset:'3px'},
  '.cm-lintRange-warning':{backgroundImage:'none',textDecoration:'underline wavy var(--scuba-warning, #ffcb74)',textUnderlineOffset:'3px'},
},{dark:true});

const lineIndent=(text:string)=>/^ */.exec(text)![0].length;

/**
 * Enter keeps the current indentation, nests after a mapping key and lines up with the
 * content of a list item. It only inserts text at the cursor and never reindents other lines.
 */
const newlineAndIndent:Command=view=>{
  if(view.state.readOnly) return false;
  const {state}=view;
  view.dispatch(state.changeByRange(range=>{
    const line=state.doc.lineAt(range.from);
    const before=line.text.slice(0,range.from-line.from);
    const content=before.replace(/\s+#.*$/,'').replace(/^\s*#.*$/,'').trimEnd();
    let indent=lineIndent(before);
    const item=/^(\s*)-( +)(?=\S)/.exec(before);
    if(item) indent=item[1].length+1+item[2].length;
    else if(/^\s*-\s*$/.test(before)) indent=lineIndent(before)+2;
    if(/:$/.test(content)) indent+=2;
    if(range.from===line.from) indent=0;
    const insert='\n'+' '.repeat(indent);
    return {changes:{from:range.from,to:range.to,insert},range:EditorSelection.cursor(range.from+insert.length)};
  }),{scrollIntoView:true,userEvent:'input'});
  return true;
};

export function createCodeEditor(options:CodeEditorOptions){
  const editable=new Compartment();
  const extensions:Extension[]=[
    lineNumbers(),
    highlightActiveLineGutter(),
    lintGutter(),
    history(),
    drawSelection(),
    highlightActiveLine(),
    bracketMatching(),
    indentUnit.of('  '),
    EditorState.tabSize.of(2),
    yaml(),
    syntaxHighlighting(highlight),
    theme,
    autocompletion({
      override:[(context:CompletionContext):CompletionResult|null=>{
        const result=options.complete(context.state.doc.toString(),context.pos);
        if(!result||!result.options.length) return null;
        // Typing only opens the list once a word has started; Ctrl+Space and the button always do.
        if(!context.explicit&&result.from===result.to&&!context.matchBefore(/[\w[\]]+$/)) return null;
        return {
          from:result.from,
          to:result.to,
          options:result.options.map(option=>({label:option.label,apply:option.apply,detail:option.detail})),
        };
      }],
      icons:false,
    }),
    keymap.of([
      {key:'Enter',run:newlineAndIndent},
      ...completionKeymap,
      ...defaultKeymap.filter(binding=>binding.key!=='Enter'),
      ...historyKeymap,
      {key:'Mod-]',run:indentMore},
      {key:'Mod-[',run:indentLess},
    ]),
    EditorView.contentAttributes.of(options.attributes),
    EditorView.updateListener.of(update=>{if(update.docChanged) options.onChange();}),
  ];
  const state=(text:string,readOnly:boolean)=>EditorState.create({
    doc:text,
    extensions:[...extensions,editable.of(readOnlyExtension(readOnly))],
  });
  const readOnlyExtension=(readOnly:boolean)=>[EditorState.readOnly.of(readOnly),EditorView.editable.of(!readOnly)];
  let readOnly=false;
  const view=new EditorView({parent:options.parent,state:state(options.text,readOnly)});

  return {
    view,
    text:()=>view.state.doc.toString(),
    /** Replace the whole draft. History restarts so undo cannot cross into another template. */
    load(text:string){
      const focused=view.hasFocus;
      view.setState(state(text,readOnly));
      if(focused) view.focus();
    },
    /** Apply a programmatic edit as the smallest change, in one undoable step. */
    replace(next:string){
      const previous=view.state.doc.toString();
      if(previous===next) return;
      let start=0;
      while(start<previous.length&&start<next.length&&previous[start]===next[start]) start++;
      let endPrevious=previous.length, endNext=next.length;
      while(endPrevious>start&&endNext>start&&previous[endPrevious-1]===next[endNext-1]){endPrevious--;endNext--;}
      view.dispatch({changes:{from:start,to:endPrevious,insert:next.slice(start,endNext)},userEvent:'input.replace'});
    },
    insert(change:{from:number;to:number;insert:string}){
      view.dispatch({
        changes:change,
        selection:EditorSelection.cursor(change.from+change.insert.length),
        scrollIntoView:true,
        userEvent:'input.snippet',
      });
      view.focus();
    },
    setReadOnly(value:boolean){
      if(value===readOnly) return;
      readOnly=value;
      view.dispatch({effects:editable.reconfigure(readOnlyExtension(value))});
    },
    setDiagnostics(issues:Issue[]){
      const length=view.state.doc.length;
      const diagnostics:Diagnostic[]=issues.map(issue=>{
        const from=Math.max(0,Math.min(length,issue.from));
        return {from,to:Math.max(from,Math.min(length,issue.to)),severity:issue.severity,message:issue.message};
      });
      view.dispatch(setDiagnostics(view.state,diagnostics));
    },
    setInvalid(invalid:boolean){
      view.contentDOM.setAttribute('aria-invalid',String(invalid));
      view.dom.classList.toggle('is-invalid',invalid);
    },
    cursor:()=>view.state.selection.main.head,
    select(from:number,to=from){
      const length=view.state.doc.length;
      view.dispatch({selection:EditorSelection.range(Math.min(from,length),Math.min(to,length)),scrollIntoView:true});
      view.focus();
    },
    suggest(){
      view.focus();
      // A button outside the editor can scroll the page, and the list only shows beside a visible cursor.
      view.dispatch({effects:EditorView.scrollIntoView(view.state.selection.main.head,{y:'center'})});
      return startCompletion(view);
    },
    revealCursor:()=>view.dispatch({effects:EditorView.scrollIntoView(view.state.selection.main.head,{y:'nearest'})}),
    focus:()=>view.focus(),
    hasFocus:()=>view.hasFocus,
    destroy:()=>view.destroy(),
  };
}

export type CodeEditor=ReturnType<typeof createCodeEditor>;

/** Read the draft text from a mounted editor. Used by browser tests in development builds. */
export function editorText(element:Element){
  return EditorView.findFromDOM(element as HTMLElement)?.state.doc.toString();
}
