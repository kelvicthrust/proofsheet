// Synthetic interaction study. No storage, network or agent actions.
const $ = selector => document.querySelector(selector)
const mode = document.body.className
const agenda = mode === 'agenda'
const inline = mode === 'inline'
const evidence = `
<h2>What changed in R6</h2>
<table><thead><tr><th>Edition</th><th>Crossing</th><th>Access</th></tr></thead>
<tbody><tr><td><strong>R6</strong></td><td>New bridge</td><td>Current</td></tr>
<tr><td>R5</td><td>Ferry landing</td><td>Preview</td></tr>
<tr><td>R4</td><td>Pine grove</td><td>Preview</td></tr></tbody></table>
<h2>Earlier editions</h2>
<p>Readers can check the previous route without changing their current map. Closing the preview returns them to R6.</p>
<button id="preview">Preview R5</button>
<iframe title="Earlier route" hidden sandbox="allow-scripts"></iframe>`
if (!$('#workspace')) document.body.innerHTML = `
<header><div class="brand"><svg aria-hidden="true" viewBox="0 0 24 26" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 1h15l5 5v19H2zM16 1v6h6M6 14l4 4 8-8"/></svg>Proofsheet</div>
<span>Field guide / R6</span><span class="push">Demo · Agent offline</span>
<button id="jump">Q7 · <span id="state">Open</span></button><button id="tray">Queue (0)</button></header>
<main>${agenda?'<nav aria-label="Agenda"><b>Review agenda</b><button data-tab="answer" class="active">Q7 · History</button><button data-tab="annotate">Route note</button><button data-tab="queue">Outbox</button></nav>':''}
<article><div class="meta"><b>Revision 6</b> North trail · Publication plan</div>
<h1>Keep earlier maps available</h1>
<p>The north trail now crosses the river by bridge. Readers with printed maps still need the ferry route for comparison.</p>
<p><mark>Show the three latest editions</mark> <button id="anchor">Q7</button> and keep the full archive intact. <button data-tab="annotate">Add note</button></p>
${inline?'':evidence}</article>
<aside id="workspace">
${agenda?'':'<div class="bar"><button data-tab="answer">Question</button><button data-tab="annotate">Note</button><button data-tab="queue">Outbox</button></div>'}
<form id="answer"><div class="tags"><b>Q7</b> Required · History</div>
<h3>Which revisions should readers see?</h3>
<p>The choice affects the reader’s list. Every edition stays in the archive.</p>
<div class="choices"><label><input type="radio" name="choice" value="Keep history" required>Keep history<small>Recommended for comparing routes.</small></label>
<label><input type="radio" name="choice" value="Current only">Current only<small>Show R6 by itself.</small></label></div>
<label for="note">Note (optional)</label><textarea id="note" rows="2" placeholder="Add a reason or a change…"></textarea>
<div class="actions"><button class="primary" id="queueAnswer">Queue answer</button></div></form>
<form id="annotate" hidden><h3>Note on the proposal</h3><p id="quote">“Show the three latest editions”</p>
<label for="body">Your note</label><textarea id="body" rows="4" required></textarea>
<div class="actions"><button class="primary">Queue note</button></div></form>
<section id="queue" hidden><h3>Outbox</h3><div id="queueList"></div></section>
<div role="status" id="message"></div>
<footer><span id="count">Nothing queued</span><button id="send" class="primary push" disabled>Send feedback</button></footer>
<small>Simulation only. Nothing leaves this page.</small></aside>
${inline?'<article>'+evidence+'</article>':''}</main>
`
const drafts = new Map(), dirty = new Set()
let receipt='', savedAnswer=false
const proposal=$('#quote').textContent
function select(tab,focus=true){
  for(const id of ['answer','annotate','queue']) $('#'+id).hidden=id!==tab
  document.querySelectorAll('.bar button,nav button').forEach(el=>{
    el.classList.toggle('active',el.dataset.tab===tab)
    el.setAttribute('aria-pressed',String(el.dataset.tab===tab))
  })
  refresh()
  if(focus) $('#workspace').scrollIntoView({block:'nearest'})
}
function refresh(){
  const n=drafts.size
  $('#tray').textContent='Queue ('+n+')'
  $('#count').textContent=n?n+' queued':'Nothing queued'
  $('#state').textContent=dirty.has('answer')?'Draft':drafts.has('answer')?'Queued':savedAnswer?'Saved':'Open'
  $('#send').disabled=!n||[...dirty].some(key=>drafts.has(key))
  $('#queueAnswer').textContent=drafts.has('answer')?'Update answer':'Queue answer'
  $('#message').textContent=[...dirty].some(key=>drafts.has(key))?'Update the queued item to include your edits.':receipt
  $('#queueList').replaceChildren()
  if(!n) $('#queueList').textContent='Queue an answer or a note to review it here.'
  for(const [key,value] of drafts){
    const row=document.createElement('section')
    const copy=document.createElement('p')
    copy.textContent=value+(dirty.has(key)?' (edits pending)':'')
    row.append(copy)
    for(const label of ['Edit','Remove']){
      const button=document.createElement('button')
      button.textContent=label
      button.onclick=()=>{
        if(label==='Edit')select(key)
        else {drafts.delete(key);dirty.add(key);refresh()}
      }
      row.append(button)
    }
    $('#queueList').append(row)
  }
}
for(const el of document.querySelectorAll('[data-tab]'))el.onclick=()=>{
  if(el.closest('article')&&!dirty.has('annotate')&&!drafts.has('annotate'))$('#quote').textContent=proposal
  select(el.dataset.tab)
}
$('#anchor').onclick=$('#jump').onclick=()=>select('answer')
$('#tray').onclick=()=>select('queue')
for(const key of ['answer','annotate']){
  $('#'+key).oninput=()=>{dirty.add(key);refresh()}
  $('#'+key).onsubmit=e=>{
    e.preventDefault()
    const value=key==='answer'?['Q7 · '+$('input:checked').value,$('#note').value.trim()]:[$('#quote').textContent,$('#body').value.trim()]
    if(!value[1]&&key==='annotate'){$('#message').textContent='Write a note before queueing.';return}
    drafts.set(key,value.filter(Boolean).join('\n'))
    dirty.delete(key)
    select('queue')
  }
}
$('#send').onclick=()=>{
  if(drafts.has('answer'))savedAnswer=true
  receipt='Saved on host · Waiting for agent\n'+[...drafts.values()].join('\n')
  for(const key of drafts.keys())$('#'+key).reset()
  if(drafts.has('annotate'))$('#quote').textContent=proposal
  drafts.clear()
  select('queue')
}
const frame=$('iframe')
$('#preview').onclick=()=>{
  frame.hidden=false
  frame.scrollIntoView({block:"center"})
  frame.srcdoc=`<!doctype html><style>body{font:15px system-ui}dialog{max-width:85%;border:none;border-radius:10px;color:#172341}dialog::backdrop{background:#25365255}button{background:white;border:1px solid #839398;padding:10px;font:inherit;border-radius:5px}</style>
  <dialog><strong>R5 · Earlier route</strong><p>The trail crossed at the ferry landing.</p>
  <button id="pin" onclick="parent.postMessage('pin','*')">Note this route</button>
  <button onclick="parent.postMessage('close','*')">Close</button></dialog>
  <script>document.querySelector('dialog').showModal()</script>`
}
window.addEventListener('message',e=>{
  if(e.source!==frame.contentWindow)return
  if(e.data==='close'){frame.hidden=true;$('#preview').focus();return}
  if(e.data!=='pin')return
  if(dirty.has('annotate')||drafts.has('annotate')){
    select('annotate')
    $('#message').textContent='Finish the existing note before changing targets.'
    return
  }
  $('#quote').textContent='R5 · “The trail crossed at the ferry landing.”'
  select('annotate')
  $('#body').focus()
})
select('answer',false)
