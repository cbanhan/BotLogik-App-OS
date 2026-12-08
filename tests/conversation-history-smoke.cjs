const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
app.setPath('userData', mkdtempSync(join(tmpdir(), 'botlogik-history-smoke-')));
app.whenReady().then(async () => {
 session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_, cb) => cb({cancel:true}));
 const win = new BrowserWindow({width:1440,height:950,show:false,webPreferences:{backgroundThrottling:false,preload:join(__dirname,'fixtures/workspace-preload.cjs')}});
 const errors=[];
 win.webContents.on('console-message',(_,level,message)=>{if(level===3) errors.push(message);});
 const run = code => win.webContents.executeJavaScript(code);
 const wait = async code => {for(let i=0;i<100;i++){if(await run(code))return;await new Promise(r=>setTimeout(r,50));}throw new Error('Timed out: '+code);};
 const click = id => run(`document.getElementById(${JSON.stringify(id)}).click()`);
 const older = {agentId:'one',provider:'codex',conversationId:'11111111-1111-4111-8111-111111111111',title:'Other saved chat',updatedAt:'2026-12-09T11:00:00Z'};
 const latest = {...older,conversationId:'22222222-2222-4222-8222-222222222222',title:'The chat just ended',updatedAt:'2026-12-08T11:00:00Z',lastUsedAt:'2026-12-08T12:00:00Z'};
 const snapshot = {sessions:[older,latest],lastChats:{one:{status:'ready',provider:'codex',conversationId:latest.conversationId}}};
 try {
  await win.loadFile(join(__dirname,'../out/renderer/index.html'));
  await wait(`!!document.querySelector('[data-agent-id="one"]')`);
  await run(`document.querySelector('[data-agent-id="one"]').click()`);
  await wait(`document.getElementById('continue-last-chat-detail').textContent.includes('next session')`);
  await click('launch-codex');
  await wait(`document.getElementById('agent-launch-overlay').classList.contains('hidden')`);
  await run(`workspaceTest.history(${JSON.stringify(snapshot)},true)`);
  await click('terminal-end-session');
  await wait(`!document.getElementById('continue-last-chat').disabled`);
  assert.equal(await run(`document.getElementById('continue-last-chat-detail').textContent`),latest.title);
  // The external transcript sorts first, but Continue must use the exact tracked ID.
  assert.equal(await run(`document.querySelector('#agent-chats button').textContent.includes('Other saved chat')`),true);
  await click('continue-last-chat');
  await wait(`workspaceTest.historyLaunches().at(-1).mode === 'resume'`);
  assert.equal(await run(`workspaceTest.historyLaunches().at(-1).conversationId`),latest.conversationId);
  await click('terminal-end-session');
  await wait(`!document.getElementById('agent-launch-overlay').classList.contains('hidden')`);
  await run(`workspaceTest.history(${JSON.stringify({...snapshot,lastChats:{one:{status:'unconfirmed',provider:'codex'}}})});window.dispatchEvent(new Event('focus'))`);
  await wait(`document.getElementById('continue-last-chat').disabled`);
  assert.match(await run(`document.getElementById('continue-last-chat-detail').textContent`),/did not report/);
  await run(`workspaceTest.history(${JSON.stringify({...snapshot,lastChats:{one:{status:'unavailable',provider:'codex',conversationId:latest.conversationId}}})});window.dispatchEvent(new Event('focus'))`);
  await wait(`document.getElementById('continue-last-chat-detail').textContent.includes('not available')`);
  await run(`document.querySelector('[data-agent-id="two"]').click()`);
  await wait(`document.getElementById('continue-last-chat-detail').textContent.includes('next session')`);
  assert.equal(await run(`document.querySelectorAll('#agent-chats button').length`),0);
  assert.deepEqual(errors,[]);
  console.log('Conversation history smoke passed: end-session refresh, exact-ID Continue, unknown/missing history, workspace isolation.');
  app.exit(0);
 } catch(error) {console.error(error);app.exit(1);}
});
