import {
  loadSyncMeta,
  saveSyncMeta,
  getCurrentUser,
  watchAuthState,
  consumeRedirectSignIn,
  signInWithGoogle,
  signOutGoogle,
  fetchCloudSnapshot,
  pushCloudSnapshot
} from '../firebase-sync.js';
import { replaceAppDataInPlace } from '../store.js';
import { showAlert, showConfirm, showToast } from './modal.js';

const $ = (id) => document.getElementById(id);

function formatSyncTime(ts) {
  if (!ts) return '未同期';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '未同期';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `最終同期: ${mm}/${dd} ${hh}:${mi}`;
}

export function createSyncView(ctx) {
  let currentUser = null;
  let syncBusy = false;
  let autoSyncTimer = null;

  function updateUI() {
    const dot = $('sync-status-dot');
    const setupSec = $('sync-setup-section');
    const connSec = $('sync-connected-section');
    const accLabel = $('sync-account-label');
    const accEmail = $('sync-account-email');
    const lastTime = $('sync-last-time');
    const autoOpt = $('opt-auto-sync');

    const signedIn = Boolean(currentUser);
    dot?.classList.toggle('hidden', !signedIn);
    setupSec?.classList.toggle('hidden', signedIn);
    connSec?.classList.toggle('hidden', !signedIn);

    const meta = loadSyncMeta(currentUser?.uid || '');
    if (autoOpt) autoOpt.checked = meta.autoSync !== false;

    if (signedIn) {
      if (accLabel) accLabel.textContent = currentUser.displayName || 'ログイン済み';
      if (accEmail) {
        accEmail.textContent = currentUser.email || '';
        accEmail.classList.toggle('hidden', !currentUser.email);
      }
      if (lastTime) lastTime.textContent = formatSyncTime(meta.lastSyncedAt);
    }
  }

  async function pushToCloud(silent = false) {
    if (!currentUser || syncBusy) return false;
    syncBusy = true;
    try {
      const res = await pushCloudSnapshot(currentUser.uid, ctx.appData);
      saveSyncMeta({ uid: currentUser.uid, lastSyncedAt: res.updatedAt });
      updateUI();
      if (!silent) showToast('クラウドへ保存しました');
      return true;
    } catch (err) {
      if (!silent) await showAlert('同期エラー', err.message || 'クラウドへの保存に失敗しました');
      return false;
    } finally {
      syncBusy = false;
    }
  }

  async function pullFromCloud(silent = false) {
    if (!currentUser || syncBusy) return false;
    syncBusy = true;
    try {
      const snap = await fetchCloudSnapshot(currentUser.uid);
      if (!snap) {
        if (!silent) showToast('クラウドにまだデータがありません');
        return false;
      }
      replaceAppDataInPlace(ctx.appData, snap.data, snap.updatedAt);
      ctx.saveRaw(true);
      saveSyncMeta({ uid: currentUser.uid, lastSyncedAt: snap.updatedAt });
      updateUI();
      ctx.refreshAllViewsAfterSync();
      if (!silent) showToast('クラウドからデータを取得しました');
      return true;
    } catch (err) {
      if (!silent) await showAlert('同期エラー', err.message || 'クラウドからの取得に失敗しました');
      return false;
    } finally {
      syncBusy = false;
    }
  }

  async function smartSync(silent = false) {
    if (!currentUser || syncBusy) return;
    syncBusy = true;
    try {
      const snap = await fetchCloudSnapshot(currentUser.uid);
      const localTs = Number(ctx.appData.updatedAt || 0);
      const cloudTs = Number(snap?.updatedAt || 0);

      if (snap && cloudTs > localTs + 1000) {
        replaceAppDataInPlace(ctx.appData, snap.data, cloudTs);
        ctx.saveRaw(true);
        saveSyncMeta({ uid: currentUser.uid, lastSyncedAt: cloudTs });
        updateUI();
        ctx.refreshAllViewsAfterSync();
        if (!silent) showToast('クラウドの最新データを反映しました');
      } else {
        const res = await pushCloudSnapshot(currentUser.uid, ctx.appData);
        saveSyncMeta({ uid: currentUser.uid, lastSyncedAt: res.updatedAt });
        updateUI();
        if (!silent) showToast('クラウドと同期しました');
      }
    } catch (err) {
      if (!silent) await showAlert('同期エラー', err.message || '同期に失敗しました');
    } finally {
      syncBusy = false;
    }
  }

  function scheduleAutoSync() {
    if (!currentUser) return;
    const meta = loadSyncMeta(currentUser.uid);
    if (!meta.autoSync) return;
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      pushToCloud(true);
    }, 1800);
  }

  function autoCheckOnStartup() {
    consumeRedirectSignIn().catch(() => {});
  }

  function closeSyncModal() {
    $('sync-modal')?.classList.add('hidden');
  }

  function bindEvents() {
    watchAuthState((user) => {
      const wasSignedIn = Boolean(currentUser);
      currentUser = user || null;
      updateUI();
      if (currentUser && !wasSignedIn) {
        const meta = loadSyncMeta(currentUser.uid);
        if (meta.autoSync) smartSync(true);
      }
    });

    $('btn-open-sync')?.addEventListener('click', () => {
      ctx.haptic(8);
      updateUI();
      $('sync-modal')?.classList.remove('hidden');
    });

    $('btn-sync-close')?.addEventListener('click', closeSyncModal);
    $('sync-modal')?.addEventListener('click', (e) => {
      if (e.target === $('sync-modal')) closeSyncModal();
    });

    $('btn-sync-google')?.addEventListener('click', async () => {
      try {
        const res = await signInWithGoogle();
        if (!res.redirected) {
          currentUser = res.user || getCurrentUser();
          updateUI();
          showToast('Googleでログインしました');
          await smartSync(false);
        }
      } catch (err) {
        await showAlert('ログインエラー', err.message || 'ログインに失敗しました');
      }
    });

    $('btn-sync-now')?.addEventListener('click', () => smartSync(false));

    $('btn-sync-pull')?.addEventListener('click', async () => {
      const ok = await showConfirm('クラウドから取得', 'この端末のデータをクラウドの最新データで上書きします。よろしいですか？', {
        confirmLabel: '取得する'
      });
      if (ok) await pullFromCloud(false);
    });

    $('btn-sync-push')?.addEventListener('click', async () => {
      const ok = await showConfirm('クラウドへ上書き', 'クラウド側のデータをこの端末のデータで上書きします。よろしいですか？', {
        confirmLabel: '上書きする'
      });
      if (ok) await pushToCloud(false);
    });

    $('opt-auto-sync')?.addEventListener('change', (e) => {
      saveSyncMeta({ autoSync: e.target.checked, uid: currentUser?.uid || '' });
      ctx.haptic(8);
    });

    $('btn-sync-disconnect')?.addEventListener('click', async () => {
      const ok = await showConfirm('ログアウトしますか？', 'この端末内の単語帳データは消えません。', {
        confirmLabel: 'ログアウト',
        danger: true
      });
      if (!ok) return;
      await signOutGoogle();
      currentUser = null;
      updateUI();
      showToast('ログアウトしました');
    });
  }

  return {
    bindEvents,
    closeSyncModal,
    scheduleAutoSync,
    autoCheckOnStartup
  };
}
