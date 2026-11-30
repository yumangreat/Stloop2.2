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
import {
  loadCloudinaryPrefs,
  saveCloudinaryPrefs,
  clearCloudinaryPrefs,
  getActiveCloudinaryConfig,
  syncAppDataImagesToCloudinary,
  warmOfflineImageCache
} from '../cloudinary-service.js';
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

  function syncCloudinaryUI() {
    const custom = loadCloudinaryPrefs();
    const active = getActiveCloudinaryConfig();
    const badge = $('cloudinary-mode-badge');
    const status = $('cloudinary-config-status');
    const cloudInp = $('input-cloudinary-cloud');
    const presetInp = $('input-cloudinary-preset');
    const resetBtn = $('btn-cloudinary-reset');

    if (badge) {
      badge.textContent = active.isCustom ? '個人枠を使用中' : '共有デフォルト';
    }
    if (status) {
      status.textContent = active.isCustom
        ? `個人枠 (${active.cloudName} / ${active.uploadPreset})`
        : `標準枠 (${active.cloudName})`;
    }
    if (cloudInp && document.activeElement !== cloudInp) {
      cloudInp.value = custom.cloudName || '';
    }
    if (presetInp && document.activeElement !== presetInp) {
      presetInp.value = custom.uploadPreset || '';
    }
    resetBtn?.classList.toggle('hidden', !active.isCustom);
  }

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
    syncCloudinaryUI();
  }

  function setSyncButtonsBusy(busy, label = '') {
    const nowBtn = $('btn-sync-now');
    const pullBtn = $('btn-sync-pull');
    const pushBtn = $('btn-sync-push');
    if (nowBtn) {
      nowBtn.disabled = busy;
      nowBtn.textContent = busy ? (label || '同期中...') : '今すぐ同期';
    }
    if (pullBtn) pullBtn.disabled = busy;
    if (pushBtn) pushBtn.disabled = busy;
  }

  async function uploadPendingPhotos(silent = false) {
    const imgRes = await syncAppDataImagesToCloudinary(ctx.appData, {
      onProgress: (cur, total) => {
        if (!silent) setSyncButtonsBusy(true, `写真同期 ${cur}/${total}`);
      }
    });
    if (imgRes.changed) {
      // Persist upgraded Cloudinary URLs locally without bumping updatedAt
      ctx.saveRaw(true);
    }
    return imgRes;
  }

  async function pushToCloud(silent = false) {
    if (!currentUser || syncBusy) return false;
    syncBusy = true;
    if (!silent) setSyncButtonsBusy(true, '同期中...');
    try {
      const imgRes = await uploadPendingPhotos(silent);
      const res = await pushCloudSnapshot(currentUser.uid, ctx.appData);
      saveSyncMeta({ uid: currentUser.uid, lastSyncedAt: res.updatedAt });
      updateUI();
      if (!silent) {
        if (imgRes.failedCount > 0) {
          showToast(`保存完了（写真${imgRes.failedCount}枚は次回再試行します）`, { duration: 4200 });
        } else if (imgRes.uploadedCount > 0) {
          showToast(`クラウドへ保存しました（写真${imgRes.uploadedCount}枚も同期）`);
        } else {
          showToast('クラウドへ保存しました');
        }
      }
      return true;
    } catch (err) {
      if (!silent) await showAlert('同期エラー', err.message || 'クラウドへの保存に失敗しました');
      return false;
    } finally {
      syncBusy = false;
      setSyncButtonsBusy(false);
    }
  }

  async function pullFromCloud(silent = false) {
    if (!currentUser || syncBusy) return false;
    syncBusy = true;
    if (!silent) setSyncButtonsBusy(true, '取得中...');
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
      warmOfflineImageCache(ctx.appData);
      if (!silent) showToast('クラウドからデータを取得しました');
      return true;
    } catch (err) {
      if (!silent) await showAlert('同期エラー', err.message || 'クラウドからの取得に失敗しました');
      return false;
    } finally {
      syncBusy = false;
      setSyncButtonsBusy(false);
    }
  }

  async function smartSync(silent = false) {
    if (!currentUser || syncBusy) return;
    syncBusy = true;
    if (!silent) setSyncButtonsBusy(true, '同期中...');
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
        warmOfflineImageCache(ctx.appData);
        if (!silent) showToast('クラウドの最新データを反映しました');
      } else {
        const imgRes = await uploadPendingPhotos(silent);
        const res = await pushCloudSnapshot(currentUser.uid, ctx.appData);
        saveSyncMeta({ uid: currentUser.uid, lastSyncedAt: res.updatedAt });
        updateUI();
        if (!silent) {
          if (imgRes.failedCount > 0) {
            showToast(`同期完了（写真${imgRes.failedCount}枚は次回再試行します）`, { duration: 4200 });
          } else if (imgRes.uploadedCount > 0) {
            showToast(`クラウドと同期しました（写真${imgRes.uploadedCount}枚も同期）`);
          } else {
            showToast('クラウドと同期しました');
          }
        }
      }
    } catch (err) {
      if (!silent) await showAlert('同期エラー', err.message || '同期に失敗しました');
    } finally {
      syncBusy = false;
      setSyncButtonsBusy(false);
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

    // Cloudinary A+B hybrid settings
    $('btn-cloudinary-save')?.addEventListener('click', () => {
      const cloudName = ($('input-cloudinary-cloud')?.value || '').trim().toLowerCase();
      const uploadPreset = ($('input-cloudinary-preset')?.value || '').trim();
      if (!cloudName || !uploadPreset) {
        showToast('Cloud Name と Upload Preset の両方を入力してください');
        return;
      }
      saveCloudinaryPrefs({ cloudName, uploadPreset });
      syncCloudinaryUI();
      ctx.haptic(10);
      showToast('個人 Cloudinary 設定を保存しました');
    });

    $('btn-cloudinary-reset')?.addEventListener('click', () => {
      clearCloudinaryPrefs();
      syncCloudinaryUI();
      ctx.haptic(8);
      showToast('共有デフォルト設定に戻しました');
    });
  }

  return {
    bindEvents,
    closeSyncModal,
    scheduleAutoSync,
    autoCheckOnStartup
  };
}
