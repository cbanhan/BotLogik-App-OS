import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { isAbsolute } from 'node:path';

const source = await readFile(new URL('../src/main/main.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('// Capture the owning session'), source.indexOf('// Staged references belong'));
function fixture() {
  const owner = {id:1}, writes = [];
  const session = {managed:true, owner, process:{write:text=>writes.push(text)}};
  const sessions = new Map([['1:a',session]]);
  const state = {result:{canceled:false,filePaths:['/Users/example/My "project"/notes.txt']}, directory:false};
  const handlers = {};
  vm.runInNewContext(code, {
    ipcMain:{handle:(name,fn)=>{handlers[name]=fn;}},
    isAbsolute, resolveWorkspacePath: async (_root, path) => { if (state.rejectPath) throw new Error('Path is outside the selected workspace'); state.onValidate?.(); return {target:path}; },
    terminalSessions:sessions, terminalKey:(id,agent)=>`${id}:${agent}`,
    BrowserWindow:{fromWebContents:()=>({})},
    dialog:{showOpenDialog:async (_window, options)=>{state.options=options; state.onPick?.(); return state.result;}},
    stat:async ()=>({isFile:()=>!state.directory,isDirectory:()=>state.directory})
  });
  return {state,session,sessions,writes,run:()=>handlers['references:pick-and-insert']({sender:owner},'a'),
    insert:path=>handlers['references:insert-path']({sender:owner},{agentId:'a',path})};
}
test('picker accepts a file or folder and pastes a quoted path without submitting', async () => {
  for (const directory of [false,true]) {
    const f = fixture(); f.state.directory=directory;
    const result = await f.run();
    assert.deepEqual(Array.from(f.state.options.properties),['openFile','openDirectory']);
    assert.equal(result.text, ' '+JSON.stringify(f.state.result.filePaths[0])+' ');
    assert.equal(f.writes[0], '\x1b[200~'+result.text+'\x1b[201~');
    assert.doesNotMatch(f.writes[0],/[\r\n]/);
  }
});
test('cancellation, invalid names, scheduled sessions and replaced sessions never paste', async () => {
  const canceled = fixture(); canceled.state.result.canceled=true;
  assert.equal((await canceled.run()).canceled,true);
  assert.equal(canceled.writes.length,0);
  const invalid=fixture(); invalid.state.result.filePaths=['/tmp/bad\nname'];
  await assert.rejects(invalid.run(),/control characters/);
  assert.equal(invalid.writes.length,0);
  const scheduled=fixture(); scheduled.session.runId='run';
  await assert.rejects(scheduled.run(),/manual/);
  assert.equal(scheduled.writes.length,0);
  const replaced=fixture(); replaced.state.onPick=()=>replaced.sessions.delete('1:a');
  await assert.rejects(replaced.run(),/session changed/);
  assert.equal(replaced.writes.length,0);
});


test('explorer references paste quoted file/folder paths and reject invalid or replaced sessions', async () => {
  for (const directory of [false, true]) {
    const f = fixture(); f.state.directory = directory;
    const result = await f.insert('/workspace/a file "name"');
    assert.equal(f.writes[0], '\x1b[200~' + result.text + '\x1b[201~');
    assert.doesNotMatch(f.writes[0], /[\r\n]/);
  }
  const outside = fixture(); outside.state.rejectPath = true;
  await assert.rejects(outside.insert('/other/file'), /outside/);
  assert.equal(outside.writes.length, 0);
  const replaced = fixture(); replaced.state.onValidate = () => replaced.sessions.delete('1:a');
  await assert.rejects(replaced.insert('/workspace/file'), /session changed/);
  assert.equal(replaced.writes.length, 0);
  for (const path of ['relative.txt', '/workspace/bad\nname', '/workspace/escape\x1b']) {
    const f = fixture(); await assert.rejects(f.insert(path), /valid/); assert.equal(f.writes.length, 0);
  }
  const shell = fixture(); shell.session.managed = false;
  await assert.rejects(shell.insert('/workspace/file'), /manual/);
  const automated = fixture(); automated.session.mode = 'prompt';
  await assert.rejects(automated.insert('/workspace/file'), /manual/);
});
