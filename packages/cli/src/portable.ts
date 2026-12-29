import { link, open, unlink, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { capture, digest, within } from '../../host/src/ingest.ts';
import { fail, canonical, type Block } from '../../contracts/src/index.ts';

function esc(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// No session or inbox object is visible to the snapshot renderer.
export async function snapshot(
  source: { path: string; workspace: string },
  dest: string,
  root: string,
  confirm?: string,
) {
  const {
    packet,
    blobs,
    bytes,
    warnings,
    digest: revision,
  } = await capture(source.path, source.workspace, root);
  const dir = await realpath(dirname(resolve(dest)));
  const target = join(dir, basename(dest));
  if (within(root, target) || !['.html', '.htm'].includes(extname(target).toLowerCase()))
    fail(422, 'destination', 'Choose an HTML destination outside the state directory.');
  function media(asset: string, alt: string) {
    const type = packet.assets.find((a) => a.id === asset)!.mediaType;
    if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(type))
      fail(422, 'image', 'Expected an image for ' + asset);
    return (
      '<img alt="' +
      esc(alt) +
      '" src="data:' +
      type +
      ';base64,' +
      bytes.get(blobs[asset])!.toString('base64') +
      '">'
    );
  }
  function render(b: Block): string {
    switch (b.kind) {
      case 'heading':
        return '<h2>' + esc(b.title) + '</h2>';
      case 'prose':
        return '<p>' + esc(b.markdown) + '</p>';
      case 'decision':
        return '<h3>' + esc(b.title) + ' · ' + b.status + '</h3><p>' + esc(b.body) + '</p>';
      case 'steps':
      case 'list': {
        const tag = b.kind === 'steps' || b.ordered ? 'ol' : 'ul';
        return '<' + tag + '>' + b.items.map((x) => '<li>' + esc(x) + '</li>').join('') + '</' + tag + '>';
      }
      case 'code':
      case 'diff':
        return '<pre>' + esc(b.body) + '</pre>';
      case 'diagram':
        return (b.fallback ? media(b.fallback, b.alt) : '') + '<pre>' + esc(b.source) + '</pre>';
      case 'slides':
        return b.pages
          .map(
            (x) => '<h3>' + esc(x.title) + '</h3>' + media(x.asset, x.title) + '<p>' + esc(x.body) + '</p>',
          )
          .join('');
      case 'table':
      case 'comparison':
        return (
          '<table><caption>' +
          esc(b.caption) +
          '</caption><tr>' +
          b.columns.map((x) => '<th>' + esc(x) + '</th>').join('') +
          '</tr>' +
          b.rows
            .map((row) => '<tr>' + row.cells.map((x) => '<td>' + esc(x) + '</td>').join('') + '</tr>')
            .join('') +
          '</table>'
        );
      case 'media':
        return (
          '<figure>' + media(b.asset, b.alt) + '<figcaption>' + esc(b.caption) + '</figcaption></figure>'
        );
      case 'preview':
        return (
          '<iframe title="' +
          esc(b.title) +
          '" sandbox="allow-scripts" srcdoc="' +
          esc(bytes.get(blobs[b.asset])!.toString()) +
          '"></iframe>'
        );
    }
  }
  const docs = packet.documents
    .map((d) => '<section><h2>' + esc(d.title) + '</h2>' + d.blocks.map(render).join('') + '</section>')
    .join('');
  const questions = packet.questions
    .map(
      (q) =>
        '<label>' +
        esc(q.id + ' · ' + q.prompt) +
        '<small>' +
        esc(q.why) +
        '</small><textarea rows="3" data-id="' +
        esc(q.id) +
        '"></textarea></label>',
    )
    .join('');
  const html =
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \x27none\x27; script-src \x27unsafe-inline\x27 data:; style-src \x27unsafe-inline\x27 data:; img-src data:; font-src data:; frame-src \x27self\x27 about:; base-uri \x27none\x27; form-action \x27none\x27"><title>' +
    esc(packet.title) +
    '</title><style>body{max-width:72ch;margin:auto;padding:22px;font:17px/1.6 Georgia,serif;color:#141a2b;overflow-wrap:anywhere}small,label,textarea,button{display:block;font:15px/1.5 system-ui}label{margin:15px 0}textarea,iframe{box-sizing:border-box;width:100%}iframe{height:70vh}img{max-width:100%}pre,table{display:block;overflow:auto}p{white-space:pre-wrap}</style><small>Offline review · ' +
    esc(packet.project) +
    ' · ' +
    revision.slice(0, 12) +
    '</small><h1>' +
    esc(packet.title) +
    '</h1><p>' +
    esc(packet.summary) +
    '</p><p>' +
    esc(packet.outcome) +
    '</p>' +
    docs +
    questions +
    (questions
      ? '<button id="copyBtn">Copy answers</button><p id="copyStatus" role="status"></p><textarea hidden id="output" readonly></textarea><script>document.querySelector("#copyBtn").onclick=async()=>{const box=document.querySelector("#output"),st=document.querySelector("#copyStatus");const vals=[...document.querySelectorAll("[data-id]")].filter(e=>e.value.trim()).map(e=>({id:e.dataset.id,text:e.value}));if(!vals.length){st.textContent="No answers filled in yet.";return}box.value=JSON.stringify(vals,null,2);box.hidden=false;box.select();try{await navigator.clipboard.writeText(box.value);st.textContent="Copied answers."}catch{try{document.execCommand("copy");st.textContent="Copied answers."}catch{st.textContent="Select and copy from the box below."}}}</script>'
      : '') +
    '</html>';
  const externalSources = packet.sources.map((s) => s.uri);
  const summary = {
    revision,
    target,
    documents: packet.documents.map((d) => d.title),
    assets: packet.assets.map((a) => a.id),
    externalLinks: externalSources,
    warnings,
    bytes: Buffer.byteLength(html),
    contentHash: digest(html),
  };
  const confirmation = digest(canonical(summary));
  if (!confirm) return { ...summary, confirmation, exported: false };
  if (confirmation !== confirm) fail(409, 'changed', 'Source or destination changed. Review export again.');
  const tmp = join(dir, '.proofsheet-' + randomUUID());
  const file = await open(tmp, 'wx', 0o600);
  try {
    await file.writeFile(html);
    await file.sync();
    await link(tmp, target);
  } finally {
    await file.close();
    await unlink(tmp);
  }
  return { ...summary, exported: true };
}
