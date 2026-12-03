// Run from the repository root with Node.js 22+ and a Chromium executable.
// node tools/generate-terrain.cjs "path/to/chrome"
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const executable = process.argv[2];
if (!executable) throw Error('Pass the path to a Chromium executable.');
const root = path.join(__dirname, '..');
const upstream = 'https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/';
const fontSha256 = 'e53dcb0dcb2922e45d01aae1ebd2f382bb81d4229b18b6b883bd170678af1f76';
const output = path.join(root, 'terrain', 'noto-jp-bold-v1');
const trace = fs.readFileSync(path.join(__dirname, 'trace-terrain.js'), 'utf8');
const codepoints = [[0x3041,0x3096],[0x30a1,0x30fa],[0x30fc,0x30fc],
  [65,90],[97,122],[48,57],[0x203b,0x203b]].flatMap(([first,last]) =>
  Array.from({length:last-first+1},(_,i)=>first+i));

async function download(file) {
  const response = await fetch(upstream + file);
  if (!response.ok) throw Error(file + ' HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(),'moji-terrain-'));
let server, chrome, ws;
(async () => {
 const font = await download('Sans/OTF/Japanese/NotoSansCJKjp-Bold.otf');
 const license = await download('LICENSE');
 const fontHash = createHash('sha256').update(font).digest('hex');
 if (fontHash !== fontSha256) throw Error('Unexpected source font SHA-256: ' + fontHash);
 fs.mkdirSync(output,{recursive:true});
 fs.writeFileSync(path.join(output,'OFL.txt'),license);
 server = http.createServer((req,res) => {
   if (req.url === '/font.otf') return res.writeHead(200,{'Content-Type':'font/otf'}).end(font);
   if (req.url === '/trace.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(trace);
   return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end('<!doctype html><html lang="ja"><script src="/trace.js"></script>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/';
 chrome=spawn(executable,['--headless','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,url],{stdio:'ignore'});
 const filename=path.join(profile,'DevToolsActivePort');
 for(let i=0;i<100&&!fs.existsSync(filename);i++)await sleep(100);
 const port=fs.readFileSync(filename,'utf8').split(/\r?\n/)[0];
 const [tab]=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
 ws=new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
 let id=0;
 const run=expression=>new Promise((r,j)=>{const key=++id;ws.onmessage=({data})=>{const m=JSON.parse(data);if(m.id!==key)return;const v=m.result;m.error||v.exceptionDetails?j(Error(JSON.stringify(m.error||v.exceptionDetails))):r(v.result.value);};ws.send(JSON.stringify({id:key,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));});
 for(let i=0;i<100&&!await run('typeof buildTerrain==="function"');i++)await sleep(100);

 await run('(async()=>{const res=await fetch("/font.otf");const f=await new FontFace("CanonicalNoto",await res.arrayBuffer(),{weight:"700"}).load();document.fonts.add(f);return true})()');
 const version=await fetch('http://127.0.0.1:'+port+'/json/version').then(r=>r.json());
 let bytes=0;
 for (const cp of codepoints) {
   const name=cp.toString(16)+'.bin';
   const encoded=await run('buildTerrain('+cp+')');
   const bytesForGlyph=Buffer.from(encoded,'base64');
   bytes+=bytesForGlyph.length;
   const target = path.join(output,name);
   if (fs.existsSync(target) && !fs.readFileSync(target).equals(bytesForGlyph)) {
     throw Error('Published terrain differs for ' + name + '. Use a new terrain version.');
   }
   fs.writeFileSync(target,bytesForGlyph);
 }
 console.log(JSON.stringify({glyphs:codepoints.length,bytes,browser:version.Browser}));
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
 ws?.close();
 server?.close();
 if (chrome?.pid && process.platform === 'win32') spawnSync('taskkill',['/PID',String(chrome.pid),'/T','/F']);
 else chrome?.kill();
 const temporaryRoot = path.resolve(os.tmpdir());
 if (path.dirname(path.resolve(profile)) === temporaryRoot && path.basename(profile).startsWith('moji-terrain-')) {
   fs.rmSync(profile,{recursive:true,force:true,maxRetries:2});
 }
});
