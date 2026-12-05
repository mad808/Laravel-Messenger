(function () {
  if (typeof window === 'undefined') return;

  var cfg = window.__PWA_CONFIG__ || {};
  var i18n = cfg.i18n || {};
  var siteName = cfg.siteName || 'Family Messenger';
  var appIcon = cfg.iconUrl || '/pwa-192x192.png';

  function t(key, fallback) {
    return i18n[key] || fallback || key;
  }

  // 1. Register Service Worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }

  // 2. Detect Standalone / Installed State
  var INSTALLED_KEY = 'fm_pwa_installed';

  function isStandaloneMode() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function isAlreadyInstalled() {
    if (isStandaloneMode()) {
      try { localStorage.setItem(INSTALLED_KEY, '1'); } catch (e) {}
      return true;
    }
    try {
      return localStorage.getItem(INSTALLED_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function markInstalled() {
    try { localStorage.setItem(INSTALLED_KEY, '1'); } catch (e) {}
    syncInstallButtons();
  }

  function isIOSDevice() {
    var ua = (window.navigator.userAgent || '').toLowerCase();
    var isClassicIOS = /iphone|ipad|ipod/.test(ua);
    var isIPadOS = ua.includes('macintosh') && navigator.maxTouchPoints > 1;
    return isClassicIOS || isIPadOS;
  }

  // 3. Deferred prompt & Install flow (explicit user trigger only — no unprompted popups)
  var deferredPrompt = null;

  function syncInstallButtons() {
    var hidden = isAlreadyInstalled();
    document.querySelectorAll('[data-pwa-install-btn]').forEach(function (btn) {
      if (hidden) {
        btn.classList.add('d-none');
      } else {
        btn.classList.remove('d-none');
      }
    });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    syncInstallButtons();
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    markInstalled();
  });

  async function triggerInstall() {
    if (isAlreadyInstalled()) return;
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        var choice = await deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          markInstalled();
        }
        deferredPrompt = null;
        return;
      } catch (e) {}
    }
    showGuideModal();
  }

  function showGuideModal() {
    var existing = document.getElementById('fmPwaGuideModal');
    if (existing) existing.remove();

    var ios = isIOSDevice();
    var modal = document.createElement('div');
    modal.id = 'fmPwaGuideModal';
    modal.className = 'modal fade';
    modal.tabIndex = -1;

    var stepsHtml = ios
      ? '<ol class="small text-body-secondary ps-3 mb-3 d-flex flex-column gap-2">' +
          '<li>' + escapeHtml(t('iosStep1', 'Tap the Share button in Safari toolbar.')) + ' <i class="bi bi-box-arrow-up text-primary"></i></li>' +
          '<li>' + escapeHtml(t('iosStep2', 'Scroll down and tap "Add to Home Screen".')) + ' <i class="bi bi-plus-square text-primary"></i></li>' +
          '<li>' + escapeHtml(t('iosStep3', 'Tap "Add" to install the app on your device.')) + '</li>' +
        '</ol>'
      : '<ol class="small text-body-secondary ps-3 mb-3 d-flex flex-column gap-2">' +
          '<li>' + escapeHtml(t('browserStep1', 'Open this website directly in Chrome, Edge, or Samsung Internet.')) + '</li>' +
          '<li>' + escapeHtml(t('browserStep2', 'Tap the browser menu icon or the Install icon in the address bar.')) + '</li>' +
          '<li>' + escapeHtml(t('browserStep3', 'Tap "Install App" or "Add to Home Screen".')) + '</li>' +
        '</ol>';

    modal.innerHTML =
      '<div class="modal-dialog modal-dialog-centered">' +
      '  <div class="modal-content border-0 shadow-lg rounded-4">' +
      '    <div class="modal-header border-0 pb-0">' +
      '      <h6 class="modal-title fw-bold d-flex align-items-center gap-2">' +
      '        <img src="' + escapeHtml(appIcon) + '" width="28" height="28" class="rounded-2" alt="">' +
             escapeHtml(t('installTitle', 'Install Application')) +
      '      </h6>' +
      '      <button type="button" class="btn-close" data-bs-dismiss="modal"></button>' +
      '    </div>' +
      '    <div class="modal-body">' +
             stepsHtml +
      '      <div class="d-flex justify-content-between align-items-center gap-2 pt-2 border-top">' +
      '        <button type="button" class="btn btn-outline-success btn-sm rounded-3" id="fmMarkInstalledBtn">' +
      '          <i class="bi bi-check2-circle me-1"></i>' + escapeHtml(t('alreadyInstalled', 'I Already Installed It')) +
      '        </button>' +
      '        <button type="button" class="btn btn-primary btn-sm rounded-3 px-3" data-bs-dismiss="modal">' +
                 escapeHtml(t('close', 'Close')) +
      '        </button>' +
      '      </div>' +
      '    </div>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(modal);
    var bsModal = window.bootstrap ? window.bootstrap.Modal.getOrCreateInstance(modal) : null;
    modal.querySelector('#fmMarkInstalledBtn').addEventListener('click', function () {
      markInstalled();
      if (bsModal) bsModal.hide();
    });
    modal.addEventListener('hidden.bs.modal', function () {
      modal.remove();
    });
    if (bsModal) bsModal.show();
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Only show a clean toastr notice if network actually drops mid-session (never a persistent yellow pill)
  window.addEventListener('offline', function () {
    if (window.toastr) {
      window.toastr.info(t('offlineMsg', 'Connection lost — cached view'));
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    syncInstallButtons();

    document.querySelectorAll('[data-pwa-install-btn]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        triggerInstall();
      });
    });
  });
})();
