// Isolated Vite renderer only: never starts the application main process or real providers.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
app.setPath('userData',mkdtempSync(join(tmpdir(),'botlogik-errors-dev-')));
app.whenReady().then(async()=>{
 let server,win;
 try {
  process.chdir(join(__dirname,'..')); // Match the app's PostCSS/Tailwind config resolution.
  const { createServer } = await import('vite');
  server=await createServer({configFile:false,root:join(__dirname,'../src/renderer'),server:{host:'127.0.0.1',port:0},logLevel:'warn'});
  await server.listen();
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,cb)=>cb({cancel:!details.url.startsWith(`${origin}/`)}));
  win=new BrowserWindow({width:1100,height:800,show:false,webPreferences:{backgroundThrottling:false,preload:join(__dirname,'fixtures/workspace-preload.cjs')}});
  const run=code=>win.webContents.executeJavaScript(code);
  const wait=async code=>{for(let i=0;i<400;i++){if(await run(`Boolean(${code})`))return;await new Promise(r=>setTimeout(r,50));}throw Error(`Timed out: ${code}`);};
  await win.loadURL(origin);
  await wait(`document.getElementById('settings-provider-error-preview') && document.querySelector('[data-agent-id="one"]')`);
  await run(`document.querySelector('[data-agent-id="one"]').click();document.getElementById('btn-settings').click()`);
  const history=await run(`localStorage.getItem('botlogik.providerErrors.v1')`);
  await run(`document.getElementById('settings-development').scrollIntoView({block:'center'});document.getElementById('settings-provider-error-preview').click()`);
  await wait(`document.getElementById('provider-errors').dataset.preview==='true'`);
  assert.equal(await run(`document.getElementById('provider-errors').hidden`),false);
  assert.match(await run(`document.getElementById('provider-errors').textContent`),/not saved to history/);
  assert.equal(await run(`localStorage.getItem('botlogik.providerErrors.v1')`),history);
  const screenshots=mkdtempSync(join(tmpdir(),'botlogik-errors-dev-preview-'));
  await run(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  assert.equal(await run(`(() => { const el=document.getElementById('settings-provider-error-preview'),r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el; })()`),true,'development toggle must remain unobstructed while preview is shown');
  writeFileSync(join(screenshots,'development-settings-preview.png'),(await win.webContents.capturePage()).toPNG());
  await run(`document.getElementById('settings-modal-close').click()`);
  await run(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  writeFileSync(join(screenshots,'development-error-preview.png'),(await win.webContents.capturePage()).toPNG());
  await run(`document.querySelector('#provider-errors .provider-error-dismiss').click()`);
  assert.equal(await run(`document.getElementById('settings-provider-error-preview').checked`),false);
  assert.equal(await run(`document.getElementById('provider-errors').hidden`),true);
  assert.equal(await run(`localStorage.getItem('botlogik.providerErrors.v1')`),history);
  await run(`workspaceTest.launchFailure('CLI_NOT_FOUND: synthetic');document.getElementById('launch-claude').click()`);
  await wait(`document.getElementById('provider-errors').textContent.includes('could not be found')`);
  const realHistory=await run(`localStorage.getItem('botlogik.providerErrors.v1')`);
  await run(`document.getElementById('btn-settings').click();document.getElementById('settings-provider-error-preview').click()`);
  assert.equal(await run(`document.getElementById('provider-errors').dataset.preview`),'true');
  await run(`document.getElementById('settings-provider-error-preview').click()`);
  assert.equal(await run(`localStorage.getItem('botlogik.providerErrors.v1')`),realHistory);
  assert.equal(await run(`document.getElementById('provider-errors').textContent.includes('could not be found')`),true);
  await run(`document.getElementById('settings-provider-error-preview').click();document.getElementById('settings-modal-close').click();document.getElementById('launch-claude').click()`);
  await wait(`document.getElementById('provider-errors').dataset.preview==='false'`);
  assert.equal(await run(`document.getElementById('settings-provider-error-preview').checked`),false);
  assert.equal(await run(`JSON.parse(localStorage.getItem('botlogik.providerErrors.v1')).length`),2);
  console.log(`Development provider error smoke passed; screenshots: ${screenshots}`);
 }catch(error){console.error(error);process.exitCode=1;}
 finally{win?.destroy();await server?.close();app.exit(process.exitCode||0);}
});
