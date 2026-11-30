import { app, dialog, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Real UI/IPC with disposable clips and a fake trash, never the user's library. */
export async function runLibrarySmoke({ mainWindow, sourceClip }) {
  const userData = app.getPath('userData');
  const clipsDir = path.join(userData, 'clips');
  assert(
    process.argv.includes('--worker-smoke-test') &&
      path.basename(userData).startsWith('clutch-smoke-') &&
      path.dirname(sourceClip.path) === clipsDir,
    'The library test requires isolated synthetic files.',
  );
  const checks = [];
  const fixtures = [];
  for (const suffix of ['A', 'B', 'C']) {
    const id = randomUUID();
    const clip = {
      ...sourceClip,
      id,
      label: `Library Test ${suffix}`,
      sequenceKind: undefined,
      path: path.join(clipsDir, `highlight-${id}.mp4`),
      createdAt: new Date().toISOString(),
    };
    await copyFile(sourceClip.path, clip.path);
    await writeFile(clip.path.replace(/\.mp4$/, '.json'), JSON.stringify(clip));
    fixtures.push(clip);
  }
  const [missing, removed, locked] = fixtures;
  const run = (code) => mainWindow.webContents.executeJavaScript(code);
  const until = async (code, message) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await run(code)) return;
      await wait(50);
    }
    throw new Error(message);
  };
  const card = (id) => `document.querySelector('[data-clip-id="${id}"]')`;
  const checkbox = (id) => `${card(id)}?.querySelector('input[type="checkbox"]')`;
  const refresh = () =>
    run(`document.querySelector('button[aria-label="Refresh library"]').click()`);
  const batchButton = `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Delete selected'))`;
  await run(
    `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.trim().startsWith('My highlights')).click()`,
  );
  await until(
    `Boolean(document.querySelector('button[aria-label="Refresh library"]'))`,
    'The Refresh library button did not appear.',
  );
  await refresh();
  await until(
    fixtures.map((clip) => `Boolean(${checkbox(clip.id)})`).join(' && '),
    'Refresh did not import the synthetic clips into the interface.',
  );
  checks.push('library-refresh-imports-files-in-ui');
  await run(
    `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Select all')).click()`,
  );
  await until(
    `Array.from(document.querySelectorAll('.clip-card input[type="checkbox"]')).every(input=>input.checked)`,
    'Select all did not check the library cards.',
  );
  await run(
    `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Clear selection')).click()`,
  );
  await until(
    `Array.from(document.querySelectorAll('.clip-card input[type="checkbox"]')).every(input=>!input.checked)`,
    'Clear selection did not uncheck the cards.',
  );
  checks.push('library-select-all-and-clear-in-ui');
  await run(`${checkbox(missing.id)}.click(); ${checkbox(removed.id)}.click()`);
  await until(
    `${checkbox(missing.id)}?.checked && ${checkbox(removed.id)}?.checked`,
    'Individual highlight selection did not work.',
  );
  await unlink(missing.path);
  await refresh();
  await until(
    `!${card(missing.id)} && ${checkbox(removed.id)}?.checked && !document.querySelector('button[aria-label="Refresh library"]').disabled`,
    'Refresh did not remove the missing video or lost the existing highlight selection.',
  );
  await access(missing.path.replace(/\.mp4$/, '.json'));
  checks.push(
    'library-refresh-removes-manually-deleted-video',
    'library-selection-pruned-after-refresh',
  );

  const originalDialog = dialog.showMessageBox;
  const originalTrash = shell.trashItem;
  const fakeTrash = path.join(userData, 'library-fake-trash');
  await mkdir(fakeTrash);
  let response = 0;
  let failLocked = true;
  const confirmations = [];
  const moved = [];
  const waitForConfirmation = async (count) => {
    for (let attempt = 0; attempt < 80 && confirmations.length < count; attempt++) await wait(50);
    assert(confirmations.length === count, 'The deletion confirmation did not arrive through IPC.');
  };
  dialog.showMessageBox = async (_window, options) => {
    confirmations.push(options.message);
    return { response };
  };
  shell.trashItem = async (file) => {
    assert(
      fixtures.some((clip) => file === clip.path || file === clip.path.replace(/\.mp4$/, '.json')),
      'The test tried to move a file outside the synthetic fixtures.',
    );
    if (failLocked && file === locked.path) throw new Error('Synthetic file is busy.');
    await rename(file, path.join(fakeTrash, path.basename(file)));
    moved.push(file);
  };
  try {
    await run(`${checkbox(locked.id)}.click()`);
    await until(
      `${checkbox(locked.id)}?.checked && !${batchButton}.disabled`,
      'The batch deletion button did not become available for two highlights.',
    );
    await run(`${batchButton}.click()`);
    await waitForConfirmation(1);
    await until(
      `!${batchButton}.disabled && ${checkbox(removed.id)}?.checked && ${checkbox(locked.id)}?.checked`,
      'Canceling deletion did not preserve the selection.',
    );
    assert(
      confirmations.length === 1 && moved.length === 0,
      'Canceling deleted files or opened more than one confirmation.',
    );
    await access(removed.path);
    await access(locked.path);
    checks.push('library-batch-cancel-keeps-files-and-selection');
    response = 1;
    await run(`${batchButton}.click()`);
    await waitForConfirmation(2);
    await until(
      `!${card(removed.id)} && ${checkbox(locked.id)}?.checked && !${batchButton}.disabled`,
      'Partial deletion did not preserve the failed highlight and its selection.',
    );
    assert(confirmations.length === 2, 'The batch opened more than one confirmation.');
    await access(locked.path);
    await access(path.join(fakeTrash, path.basename(removed.path)));
    checks.push('library-batch-single-confirmation', 'library-batch-partial-failure-keeps-retry');
    failLocked = false;
    await run(`${batchButton}.click()`);
    await waitForConfirmation(3);
    await until(
      `!${card(locked.id)} && Array.from(document.querySelectorAll('.clip-card input[type="checkbox"]')).every(input=>!input.checked)`,
      'Retrying deletion did not remove the remaining highlight and clear its selection.',
    );
    await access(sourceClip.path);
    assert(
      confirmations.length === 3 && moved.length === 4,
      'The batch test moved an incorrect number of files.',
    );
    checks.push('library-batch-retry-removes-remaining-only');
    return { checks, confirmationCount: confirmations.length, movedFiles: moved.length };
  } finally {
    dialog.showMessageBox = originalDialog;
    shell.trashItem = originalTrash;
  }
}
