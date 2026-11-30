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
    'O teste da biblioteca exige arquivos sintéticos isolados.',
  );
  const checks = [];
  const fixtures = [];
  for (const suffix of ['A', 'B', 'C']) {
    const id = randomUUID();
    const clip = {
      ...sourceClip,
      id,
      label: `Teste Biblioteca ${suffix}`,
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
    run(`document.querySelector('button[aria-label="Atualizar biblioteca"]').click()`);
  const batchButton = `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Excluir selecionados'))`;
  await run(
    `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.trim().startsWith('Meus highlights')).click()`,
  );
  await until(
    `Boolean(document.querySelector('button[aria-label="Atualizar biblioteca"]'))`,
    'O botão Atualizar biblioteca não apareceu.',
  );
  await refresh();
  await until(
    fixtures.map((clip) => `Boolean(${checkbox(clip.id)})`).join(' && '),
    'Atualizar não importou os clipes sintéticos para a interface.',
  );
  checks.push('library-refresh-imports-files-in-ui');
  await run(
    `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Selecionar todos')).click()`,
  );
  await until(
    `Array.from(document.querySelectorAll('.clip-card input[type="checkbox"]')).every(input=>input.checked)`,
    'Selecionar todos não marcou os cards da biblioteca.',
  );
  await run(
    `Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Limpar seleção')).click()`,
  );
  await until(
    `Array.from(document.querySelectorAll('.clip-card input[type="checkbox"]')).every(input=>!input.checked)`,
    'Limpar seleção não desmarcou os cards.',
  );
  checks.push('library-select-all-and-clear-in-ui');
  await run(`${checkbox(missing.id)}.click(); ${checkbox(removed.id)}.click()`);
  await until(
    `${checkbox(missing.id)}?.checked && ${checkbox(removed.id)}?.checked`,
    'A seleção individual de replays não funcionou.',
  );
  await unlink(missing.path);
  await refresh();
  await until(
    `!${card(missing.id)} && ${checkbox(removed.id)}?.checked && !document.querySelector('button[aria-label="Atualizar biblioteca"]').disabled`,
    'Atualizar não removeu o vídeo ausente ou perdeu a seleção do replay existente.',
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
    assert(confirmations.length === count, 'A confirmação da exclusão não chegou pelo IPC.');
  };
  dialog.showMessageBox = async (_window, options) => {
    confirmations.push(options.message);
    return { response };
  };
  shell.trashItem = async (file) => {
    assert(
      fixtures.some((clip) => file === clip.path || file === clip.path.replace(/\.mp4$/, '.json')),
      'O teste tentou mover um arquivo fora das fixtures sintéticas.',
    );
    if (failLocked && file === locked.path) throw new Error('Arquivo sintético ocupado.');
    await rename(file, path.join(fakeTrash, path.basename(file)));
    moved.push(file);
  };
  try {
    await run(`${checkbox(locked.id)}.click()`);
    await until(
      `${checkbox(locked.id)}?.checked && !${batchButton}.disabled`,
      'O botão de exclusão em lote não habilitou para dois replays.',
    );
    await run(`${batchButton}.click()`);
    await waitForConfirmation(1);
    await until(
      `!${batchButton}.disabled && ${checkbox(removed.id)}?.checked && ${checkbox(locked.id)}?.checked`,
      'Cancelar a exclusão não preservou a seleção.',
    );
    assert(
      confirmations.length === 1 && moved.length === 0,
      'Cancelar apagou arquivos ou abriu mais de uma confirmação.',
    );
    await access(removed.path);
    await access(locked.path);
    checks.push('library-batch-cancel-keeps-files-and-selection');
    response = 1;
    await run(`${batchButton}.click()`);
    await waitForConfirmation(2);
    await until(
      `!${card(removed.id)} && ${checkbox(locked.id)}?.checked && !${batchButton}.disabled`,
      'A exclusão parcial não preservou o replay com falha e sua seleção.',
    );
    assert(confirmations.length === 2, 'O lote abriu mais de uma confirmação.');
    await access(locked.path);
    await access(path.join(fakeTrash, path.basename(removed.path)));
    checks.push('library-batch-single-confirmation', 'library-batch-partial-failure-keeps-retry');
    failLocked = false;
    await run(`${batchButton}.click()`);
    await waitForConfirmation(3);
    await until(
      `!${card(locked.id)} && Array.from(document.querySelectorAll('.clip-card input[type="checkbox"]')).every(input=>!input.checked)`,
      'Repetir a exclusão não removeu o replay restante e limpou sua seleção.',
    );
    await access(sourceClip.path);
    assert(
      confirmations.length === 3 && moved.length === 4,
      'O teste de lote moveu uma quantidade incorreta de arquivos.',
    );
    checks.push('library-batch-retry-removes-remaining-only');
    return { checks, confirmationCount: confirmations.length, movedFiles: moved.length };
  } finally {
    dialog.showMessageBox = originalDialog;
    shell.trashItem = originalTrash;
  }
}
