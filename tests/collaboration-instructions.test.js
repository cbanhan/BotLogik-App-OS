import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectCollaborationInstructionFile } from '../src/main/collaboration-context.js';

async function workspace(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'botlogik-instructions-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const name of ['Claude.md', 'CLAUDE.MD', 'Agent.md', 'aGeNt.Md', 'Agents.md', 'AGENTS.md']) {
  test(`instruction discovery preserves actual filename ${name}`, async t => {
    const root = await workspace(t);
    await writeFile(join(root, name), 'Use these synthetic instructions.');
    assert.equal(await detectCollaborationInstructionFile(root), name);
  });
}

test('instruction discovery deterministically prefers agent then agents then claude regardless of casing', async t => {
  const root = await workspace(t);
  await writeFile(join(root, 'CLAUDE.md'), 'Claude instructions.');
  await writeFile(join(root, 'Agents.MD'), 'Plural instructions.');
  await writeFile(join(root, 'AGENT.md'), 'Singular instructions.');
  assert.equal(await detectCollaborationInstructionFile(root), 'AGENT.md');
  await rm(join(root, 'AGENT.md'));
  assert.equal(await detectCollaborationInstructionFile(root), 'Agents.MD');
  await rm(join(root, 'Agents.MD'));
  assert.equal(await detectCollaborationInstructionFile(root), 'CLAUDE.md');
});

test('instruction discovery is root-only and provides a clear missing-file error', async t => {
  const root = await workspace(t);
  await mkdir(join(root, 'nested')); await writeFile(join(root, 'nested', 'agent.md'), 'Nested file.');
  await assert.rejects(detectCollaborationInstructionFile(root), /No instruction file found.*workspace root/);
});

test('instruction discovery rejects a preferred symlink rather than selecting a lower-priority file', async t => {
  const root = await workspace(t);
  await writeFile(join(root, 'source.md'), 'Synthetic symlink target.');
  await writeFile(join(root, 'CLAUDE.md'), 'Safe lower-priority instructions.');
  await symlink(join(root, 'source.md'), join(root, 'Agent.md'));
  await assert.rejects(detectCollaborationInstructionFile(root), /Symlinked instruction/);
});

test('instruction discovery rejects non-file and invalid-text candidates', async t => {
  const root = await workspace(t);
  await mkdir(join(root, 'Agents.md'));
  await assert.rejects(detectCollaborationInstructionFile(root), /Instruction file must be text/);
  await rm(join(root, 'Agents.md'), { recursive: true });
  await writeFile(join(root, 'AGENTS.md'), 'Invalid\0content');
  await assert.rejects(detectCollaborationInstructionFile(root), /Instruction file must contain text/);
});
