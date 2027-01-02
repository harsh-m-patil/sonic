'use strict';
// Commits the files on the Git changes page.
interface CommitForm {id?: string; folder: string; message: string; branch: string; from: string; left: Set<string>; identity?: boolean; name: string; email: string; error?: string}
let commitForm: CommitForm | null=null;
// The open thread's task says it best. Otherwise, name the files.
function commitMessage(files: ChangedFile[],folder: string) {
  const title=!folder && current?.title;
  if(title) return title;
  const only=files.length===1 && files[0]!,verb=files.every(file=>['added','untracked'].includes(gitStatus(file)))?'Add':files.every(file=>gitStatus(file)==='deleted')?'Delete':'Update';
  return verb+' '+(only?base(only.path):plural(files.length,'file'));
}
function showCommit() {
  const {files,branch}=gitSeen!;
  if(files.some(unmerged)) return toast('Resolve the conflicts first.','blocked');
  const from=branchName(branch)==='Detached HEAD'?'':branchName(branch);
  commitForm={folder:gitFolder,message:commitMessage(files,gitFolder),branch:from,from,left:new Set(),name:'',email:''};
  drawCommit();
}
function drawCommit() {
  const form=commitForm!,files=gitSeen!.files,asking=!!form.id;
  modal('commit','Commit');
  const message=el('textarea'),branch=el('input'),note=el('small','commit-note'),list=el('div','commit-files');
  const submit=button('',()=>{
    const paths=files.filter(file=>!form.left.has(file.path)).map(file=>file.path);
    form.error='';
    form.id=rpc('commit',{...(form.folder && {project:form.folder}),message:form.message,paths,branch:form.branch.trim(),...(form.identity && {name:form.name,email:form.email})});
    drawCommit();
  },'primary');
  const update=()=>{
    const count=files.length-form.left.size,name=form.branch.trim();
    submit.textContent=asking?'Committing…':`Commit ${plural(count,'file')}`;
    submit.disabled=asking || !count || !form.message.trim() || !!form.identity && !(form.name.trim() && form.email.trim());
    note.textContent=name && name!==form.from?'Creates this branch and commits to it.':/^(main|master)$/.test(name)?'Sonic can’t push this branch. Type another name to start a new one.':'Type another name to start a new branch.';
  };
  const field=(label: string,input: HTMLInputElement | HTMLTextAreaElement,key: 'message' | 'branch' | 'name' | 'email')=>{
    const caption=el('label','caption',label);input.id='commit-'+key;caption.setAttribute('for',input.id);
    input.value=form[key];input.disabled=asking;input.oninput=()=>{form[key]=input.value;update();};
    panel.append(caption,input);
  };
  if(form.error) {const error=el('p','error',form.error);error.setAttribute('role','alert');panel.append(error);}
  if(form.identity) {
    panel.append(el('p','','Git puts a name and email on every commit, and anyone who can see the repository can see them. They are saved for all your projects.'));
    const name=el('input'),email=el('input');email.type='email';email.autocapitalize='off';
    field('Your name',name,'name');field('Your email',email,'email');
  }
  message.rows=3;message.maxLength=10000;field('Message',message,'message');
  branch.autocapitalize='off';branch.spellcheck=false;branch.autocomplete='off';field('Branch',branch,'branch');
  panel.append(note,submit);
  for(const file of files) {
    const item=button('',()=>{
      if(form.left.has(file.path)) form.left.delete(file.path);else form.left.add(file.path);
      item.setAttribute('aria-checked',String(!form.left.has(file.path)));update();
    },'row'),mark=el('span','commit-check'),label=el('span','',base(file.path)),lines=lineCounts(file);
    mark.append(icon('check'));label.append(el('small','',file.path));
    item.setAttribute('role','checkbox');item.setAttribute('aria-checked',String(!form.left.has(file.path)));item.disabled=asking;
    item.append(mark,label);if(lines) item.append(lines);
    list.append(item);
  }
  panel.append(el('h3','caption','Files'),list);update();
}
function commitResult(e: BridgeEvent) {
  const form=commitForm;
  if(!form || e.id!==form.id) return;
  form.id=undefined;
  const open=sheet==='commit';
  if(e.error || e.identity) {
    form.error=e.error;form.identity ||= !!e.identity;
    if(open) drawCommit();else if(e.error) toast(e.error,'failed');
    // Files may have changed, or a branch been made, before it failed.
    return refreshChanges();
  }
  commitForm=null;
  if(open) close();
  toast(`Committed ${e.commit} on ${e.branch}.`,'done',['GitHub',()=>leaving(()=>showGithub(form.folder))]);
  refreshChanges();
}
