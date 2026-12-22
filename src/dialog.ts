import { t } from '../core/i18n';

/**
 * A confirmation popup (instead of the browser's plain confirm box). Resolves to true when the user confirms.
 * Escape, the Cancel button or a click outside the box all count as "no".
 */
export function confirmDialog(message: string, confirmLabel: string, danger = true): Promise<boolean> {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.className = 'confirm';
    const p = document.createElement('p');
    p.textContent = message;
    const row = document.createElement('div');
    row.className = 'confirm-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'btn alt'; cancel.textContent = t('dialog.cancel');
    const ok = document.createElement('button');
    ok.type = 'button'; ok.className = 'btn' + (danger ? ' danger' : ''); ok.textContent = confirmLabel;
    row.append(cancel, ok);
    dlg.append(p, row);
    document.body.append(dlg);

    let answer = false;
    const finish = (v: boolean) => { answer = v; dlg.close(); };
    cancel.onclick = () => finish(false);
    ok.onclick = () => finish(true);
    dlg.addEventListener('click', e => { if (e.target === dlg) finish(false); });   // click on the backdrop
    dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
    dlg.showModal();
    cancel.focus();                                                                  // the safe choice is focused
  });
}
