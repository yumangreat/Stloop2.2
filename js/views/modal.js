const $ = (id) => document.getElementById(id);

let activeDialogResolver = null;
let onEscapeAllModals = null;

function closeDialog(result) {
  const modal = $('app-dialog-modal');
  modal?.classList.add('hidden');
  const resolve = activeDialogResolver;
  activeDialogResolver = null;
  if (resolve) resolve(result);
}

export function showAlert(title, message = '', { confirmLabel = 'OK' } = {}) {
  return new Promise((resolve) => {
    if (activeDialogResolver) closeDialog(null);
    activeDialogResolver = resolve;

    const modal = $('app-dialog-modal');
    const titleEl = $('dialog-title');
    const msgEl = $('dialog-message');
    const inputEl = $('dialog-input');
    const actionsEl = $('dialog-actions');
    if (!modal || !actionsEl) {
      resolve(true);
      return;
    }

    if (titleEl) titleEl.textContent = title || '';
    if (msgEl) {
      msgEl.textContent = message || '';
      msgEl.classList.toggle('hidden', !message);
    }
    inputEl?.classList.add('hidden');

    actionsEl.className = 'dialog-actions';
    actionsEl.innerHTML = '';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'solid-action-btn primary';
    okBtn.textContent = confirmLabel;
    okBtn.addEventListener('click', () => closeDialog(true));
    actionsEl.appendChild(okBtn);

    modal.classList.remove('hidden');
  });
}

export function showConfirm(title, message = '', { confirmLabel = 'OK', cancelLabel = 'キャンセル', danger = false } = {}) {
  return new Promise((resolve) => {
    if (activeDialogResolver) closeDialog(false);
    activeDialogResolver = resolve;

    const modal = $('app-dialog-modal');
    const titleEl = $('dialog-title');
    const msgEl = $('dialog-message');
    const inputEl = $('dialog-input');
    const actionsEl = $('dialog-actions');
    if (!modal || !actionsEl) {
      resolve(false);
      return;
    }

    if (titleEl) titleEl.textContent = title || '';
    if (msgEl) {
      msgEl.textContent = message || '';
      msgEl.classList.toggle('hidden', !message);
    }
    inputEl?.classList.add('hidden');

    actionsEl.className = 'dialog-actions row';
    actionsEl.innerHTML = '';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'solid-action-btn';
    cancelBtn.textContent = cancelLabel;
    cancelBtn.addEventListener('click', () => closeDialog(false));

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = `solid-action-btn ${danger ? 'danger-solid' : 'primary'}`;
    okBtn.textContent = confirmLabel;
    okBtn.addEventListener('click', () => closeDialog(true));

    actionsEl.appendChild(cancelBtn);
    actionsEl.appendChild(okBtn);
    modal.classList.remove('hidden');
  });
}

export function showPrompt(title, defaultValue = '', { placeholder = '', confirmLabel = 'OK', cancelLabel = 'キャンセル' } = {}) {
  return new Promise((resolve) => {
    if (activeDialogResolver) closeDialog(null);
    activeDialogResolver = resolve;

    const modal = $('app-dialog-modal');
    const titleEl = $('dialog-title');
    const msgEl = $('dialog-message');
    const inputEl = $('dialog-input');
    const actionsEl = $('dialog-actions');
    if (!modal || !inputEl || !actionsEl) {
      resolve(null);
      return;
    }

    if (titleEl) titleEl.textContent = title || '';
    msgEl?.classList.add('hidden');
    inputEl.classList.remove('hidden');
    inputEl.value = String(defaultValue ?? '');
    inputEl.placeholder = placeholder || '';

    const submit = () => closeDialog(inputEl.value);

    actionsEl.className = 'dialog-actions row';
    actionsEl.innerHTML = '';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'solid-action-btn';
    cancelBtn.textContent = cancelLabel;
    cancelBtn.addEventListener('click', () => closeDialog(null));

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'solid-action-btn primary';
    okBtn.textContent = confirmLabel;
    okBtn.addEventListener('click', submit);

    inputEl.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    };

    actionsEl.appendChild(cancelBtn);
    actionsEl.appendChild(okBtn);
    modal.classList.remove('hidden');
    setTimeout(() => {
      inputEl.focus();
      inputEl.select?.();
    }, 30);
  });
}

export function showChoiceDialog(title, message = '', choices = []) {
  return new Promise((resolve) => {
    if (activeDialogResolver) closeDialog(null);
    activeDialogResolver = resolve;

    const modal = $('app-dialog-modal');
    const titleEl = $('dialog-title');
    const msgEl = $('dialog-message');
    const inputEl = $('dialog-input');
    const actionsEl = $('dialog-actions');
    if (!modal || !actionsEl) {
      resolve(null);
      return;
    }

    if (titleEl) titleEl.textContent = title || '';
    if (msgEl) {
      msgEl.textContent = message || '';
      msgEl.classList.toggle('hidden', !message);
    }
    inputEl?.classList.add('hidden');

    actionsEl.className = 'dialog-actions';
    actionsEl.innerHTML = '';

    choices.forEach((ch) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const variantCls = ch.variant === 'primary' ? 'primary' : (ch.variant === 'danger' ? 'danger-solid' : '');
      btn.className = `solid-action-btn ${variantCls}`.trim();
      btn.textContent = ch.label;
      btn.addEventListener('click', () => closeDialog(ch.value));
      actionsEl.appendChild(btn);
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'outline-full-btn';
    cancelBtn.textContent = 'キャンセル';
    cancelBtn.addEventListener('click', () => closeDialog(null));
    actionsEl.appendChild(cancelBtn);

    modal.classList.remove('hidden');
  });
}

export function showToast(message, options = {}) {
  const container = $('toast-container');
  if (!container || !message) return;

  const duration = Number(options?.duration || 2600);
  const el = document.createElement('div');
  el.className = 'toast-item';

  const span = document.createElement('span');
  span.textContent = message;
  el.appendChild(span);

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    if (el.parentNode) el.parentNode.removeChild(el);
  };

  if (options?.actionLabel && typeof options?.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action-btn';
    btn.textContent = options.actionLabel;
    btn.addEventListener('click', () => {
      dismiss();
      options.onAction();
    });
    el.appendChild(btn);
  }

  container.appendChild(el);
  timer = setTimeout(dismiss, duration);
}

export function openLightbox(src) {
  if (!src) return;
  const box = $('image-lightbox');
  const img = $('lightbox-img');
  if (!box || !img) return;
  img.src = src;
  box.classList.remove('hidden');
}

export function openShortcutsModal() {
  $('shortcuts-modal')?.classList.remove('hidden');
}

export function isAnyModalOpen() {
  const modals = document.querySelectorAll('.modal-backdrop:not(.hidden):not(.is-minimized), .lightbox-backdrop:not(.hidden)');
  return modals.length > 0;
}

export function initModalListeners(onCloseAll = null) {
  onEscapeAllModals = onCloseAll;

  $('image-lightbox')?.addEventListener('click', () => {
    $('image-lightbox')?.classList.add('hidden');
  });

  $('btn-shortcuts-close')?.addEventListener('click', () => {
    $('shortcuts-modal')?.classList.add('hidden');
  });

  $('shortcuts-modal')?.addEventListener('click', (e) => {
    if (e.target === $('shortcuts-modal')) $('shortcuts-modal')?.classList.add('hidden');
  });

  $('app-dialog-modal')?.addEventListener('click', (e) => {
    if (e.target === $('app-dialog-modal')) closeDialog(null);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (activeDialogResolver) {
      closeDialog(null);
      return;
    }
    if (!$('image-lightbox')?.classList.contains('hidden')) {
      $('image-lightbox')?.classList.add('hidden');
      return;
    }
    if (!$('shortcuts-modal')?.classList.contains('hidden')) {
      $('shortcuts-modal')?.classList.add('hidden');
      return;
    }
    if (typeof onEscapeAllModals === 'function') onEscapeAllModals();
  });
}
