// node test/browser.mjs [Ausgabeordner] [Namensanfang der Szenarien]  - kompletter Ablauf in Chrome (headless, eigenes Profil)
// LRP_DOCS = anderer Ordner mit der Seite (release.py prueft so den Upload-Ordner)
// ueber http://127.0.0.1 und als lokale Datei. Ausgabe (enthaelt ROMs!) nur in den Temp-Ordner.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), P = path.dirname(root), docs = process.env.LRP_DOCS ? path.resolve(process.env.LRP_DOCS) : path.join(root, 'docs');
const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'lrp-'))); fs.mkdirSync(out, { recursive: true });
const CHROME = [process.env.CHROME, ...['C:/Program Files', 'C:/Program Files (x86)', process.env.LOCALAPPDATA].map(d => d + '/Google/Chrome/Application/chrome.exe'),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(f => f && fs.existsSync(f));
if (!CHROME) throw new Error('Chrome/Edge nicht gefunden, Pfad in CHROME angeben');
console.log(CHROME);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const srv = http.createServer((q, r) => {
  const f = path.join(docs, q.url === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(docs) || !fs.existsSync(f)) { r.writeHead(404).end(); return; }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }).end(fs.readFileSync(f));
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lrp-prof-'));
const cr = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, no) => { let s = ''; cr.stderr.on('data', d => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); setTimeout(() => no(new Error('Chrome startet nicht: ' + s)), 20000).unref(); });
const ws = new WebSocket(wsUrl); await new Promise(r => { ws.onopen = r; });
let id = 0, bad = 0; const wait = new Map(), events = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w[1](new Error(JSON.stringify(d.error))) : w[0](d.result); } else events.push(d); };
const cmd = (method, params = {}, sessionId) => new Promise((a, b) => { wait.set(++id, [a, b]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const check = (c, m) => { console.log((c ? 'ok    ' : 'FEHLER ') + m); if (!c) bad++; };
const zips = d => fs.readdirSync(path.join(P, d)).filter(f => /\.zip$/.test(f) && fs.statSync(path.join(P, d, f)).size < 5e6).map(f => path.join(P, d, f));

async function scenario(name, url, { board, jic, fam, lang, shots, roms }) {
  if (process.argv[3] && !name.startsWith(process.argv[3])) return;
  const dl = path.join(out, name); fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl);
  const { targetId } = await cmd('Target.createTarget', { url: 'about:blank' });
  const { sessionId: s } = await cmd('Target.attachToTarget', { targetId, flatten: true });
  const c = (m, p) => cmd(m, p, s);
  const js = async e => { const r = await c('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  const until = async (e, m) => { for (let i = 0; i < 200; i++) { if (await js(e)) return; await new Promise(r => setTimeout(r, 100)); } throw new Error('Zeit abgelaufen: ' + m); };
  const files = async (sel, f) => { const { root: r } = await c('DOM.getDocument'); const { nodeId } = await c('DOM.querySelector', { nodeId: r.nodeId, selector: sel }); await c('DOM.setFileInputFiles', { nodeId, files: f }); };
  const shot = async n => { const { cssContentSize: z } = await c('Page.getLayoutMetrics'); const { data } = await c('Page.captureScreenshot', { captureBeyondViewport: true, clip: { x: 0, y: 0, width: z.width, height: Math.min(z.height, 2200), scale: 1 } }); fs.writeFileSync(path.join(out, n + '.png'), Buffer.from(data, 'base64')); };
  events.length = 0;
  for (const d of ['Page', 'DOM', 'Runtime', 'Network', 'Log']) await c(d + '.enable');
  await cmd('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  await c('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await c('Page.navigate', { url }); await until('document.readyState==="complete" && !!document.querySelector("#board option")', 'Seite');
  await js(`document.querySelector('[data-lang=${lang}]').click()`);
  if (board) {       // erst das Board, dann die Variante
    const set = (sel, v) => js(`(b=>{b.value=${JSON.stringify(v)};b.dispatchEvent(new Event('change'));return b.value})(document.getElementById('${sel}'))`);
    const b = JSON.parse(await js(`JSON.stringify(LRP.boards.find(b=>b.id==='${board}'))`));
    check(await js('document.getElementById("variant").disabled'), name + ': Variante ohne Board gesperrt');
    await set('board', b.board);
    const n = await js('[...document.querySelectorAll("#variant option:not(:disabled)")].filter(o=>o.value).length');
    if (n === 1) check(await js('document.getElementById("variant").value') === board, name + ': einzige Variante vorgewaehlt');
    else check(await set('variant', board) === board, name + ': Variante aus ' + n + ' gewaehlt');
  }
  if (jic) await files('#fileJic', [jic]);
  if (fam) {         // unbekannte Datei: das System waehlt der Anwender
    await until('!document.getElementById("ownFam").hidden && document.querySelectorAll("#fam option").length>1', 'Systemauswahl');
    await js(`(b=>{b.value='${fam}';b.dispatchEvent(new Event('change'))})(document.getElementById('fam'))`);
  }
  await files('#fileRom', (roms || ['my_PINMAME', 'pinmame']).flatMap(zips));
  await until('!document.getElementById("go").disabled', 'Spiele bereit');
  await js('document.getElementById("go").click()'); await until('!!document.querySelector("#outMsg .ok")', 'Ergebnis');
  console.log('       ' + await js('document.getElementById("sum").innerText+" | "+document.getElementById("outMsg").innerText'));
  await js('document.getElementById("log").click()');
  let got = []; for (let i = 0; i < 50 && (got.length < 2 || got.some(f => /crdownload/.test(f))); i++) { await new Promise(r => setTimeout(r, 100)); got = fs.readdirSync(dl); }
  check(got.length === 2, name + ': Downloads ' + got.join(', '));
  if (shots) {
    check(await js('document.fonts.check("20px Kaushan Script") && [...document.images].every(i=>i.naturalWidth>0)'), name + ': Schrift und Logo geladen');
    await shot(name);
    await c('Emulation.setDeviceMetricsOverride', { width: 380, height: 800, deviceScaleFactor: 1, mobile: true });
    check(await js('document.documentElement.scrollWidth<=innerWidth'), name + ': kein Querscrollen bei 380 px'); await shot(name + '_mobil');
  }
  const mine = events.filter(e => e.sessionId === s);
  const errs = mine.filter(e => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded' && e.params.entry.level === 'error' && !/favicon/.test(e.params.entry.url || ''));
  check(!errs.length, name + ': keine Konsolenfehler ' + errs.map(e => JSON.stringify(e.params).slice(0, 300)).join('\n'));
  const req = mine.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request);
  const origin = url.startsWith('file') ? 'file:' : new URL(url).origin;
  check(req.every(r => r.method === 'GET' && !r.hasPostData && (r.url.startsWith(origin) || r.url.startsWith('blob:'))), name + ': ' + req.length + ' Anfragen, nur eigene Dateien, nichts gesendet');
  await cmd('Target.closeTarget', { targetId });
}
try {
  const web = `http://127.0.0.1:${srv.address().port}/`, file = pathToFileURL(path.join(docs, 'index.html')).href;
  await scenario('web_fa80', web, { board: 'fa80_p515', lang: 'de', shots: true });
  await scenario('web_bin', web, { board: 'fa80_bin', lang: 'en' });
  await scenario('datei_fa1', file, { jic: path.join(P, 'FPGA System1/FPGA_source/bin/HW21x_Cyclone10/GottFA1_PLuS_v930.jic'), lang: 'fr' });
  await scenario('datei_mitgeliefert', file, { board: 'fa1_131', lang: 'de', shots: true });
  // gueltige, aber unbekannte Datei: ein Bit im Bitstream geaendert, CRC neu
  const u = fs.readFileSync(path.join(P, 'FPGA System80/FPGA_source/bin/PLuS/HW2.1x/Cyclone_IV/GottFA80_PLuS_v515.jic')); u[0x9D + 0x1000] ^= 1;
  let k = 0xFFFF; for (const x of u.subarray(0, -2)) { k ^= x; for (let i = 0; i < 8; i++) k = k & 1 ? (k >> 1) ^ 0x8408 : k >> 1; }
  u.writeUInt16LE(k ^ 0xFFFF, u.length - 2); const uf = path.join(out, 'unbekannt.jic'); fs.writeFileSync(uf, u);
  await scenario('datei_unbekannt', file, { jic: uf, fam: 'fa80', lang: 'de' });
  const R = 'Soundboards/FPGA Soundboard GTB/Gosof80B/roms';
  await scenario('web_hw20', web, { board: 'fa80_s565', lang: 'de', roms: ['my_PINMAME', 'pinmame', R], shots: true });
  await scenario('web_gosof80', web, { board: 'gs80_7', lang: 'fr' });
  await scenario('web_gosof80_hw4', web, { board: 'gs80_5', lang: 'de', shots: true });
  await scenario('web_gosof80b', web, { board: 'gs80b_8', lang: 'en', roms: [R], shots: true });
  await scenario('datei_gosof80b_sys3', file, { board: 'gs80b_11', lang: 'de', roms: [R + '/SYS3/roms_Gruppe1'] });
} catch (e) { bad++; console.log(e.stack); }
finally { await cmd('Browser.close').catch(() => {}); srv.close(); await new Promise(r => { if (cr.exitCode !== null) r(); else cr.once('exit', r); setTimeout(r, 5000).unref(); }); try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Temp */ } }
console.log(bad ? bad + ' Fehler' : 'alles ok', '- Ausgabe:', out);
process.exit(bad ? 1 : 0);
