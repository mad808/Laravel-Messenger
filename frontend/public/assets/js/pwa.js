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
  var DAILY_KEY = 'fm_pwa_daily_prompt';
  var SESSION_KEY = 'fm_pwa_seen_session';
  var MAX_DAILY_SHOWS = 5;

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
    hideBanner();
    syncInstallButtons();
  }

  function isIOSDevice() {
    var ua = (window.navigator.userAgent || '').toLowerCase();
    var isClassicIOS = /iphone|ipad|ipod/.test(ua);
    var isIPadOS = ua.includes('macintosh') && navigator.maxTouchPoints > 1;
    return isClassicIOS || isIPadOS;
  }

  function todayStr() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function getDailyState() {
    var today = todayStr();
    try {
      var raw = JSON.parse(localStorage.getItem(DAILY_KEY) || '{}');
      if (raw && raw.date === today) {
        return { date: today, count: Number(raw.count) || 0 };
      }
    } catch (e) {}
    return { date: today, count: 0 };
  }

  function incrementDailyCount() {
    var state = getDailyState();
    state.count += 1;
    try { localStorage.setItem(DAILY_KEY, JSON.stringify(state)); } catch (e) {}
  }

  // 3. Deferred prompt & Install flow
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
    maybeShowDailyBanner(true);
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    markInstalled();
  });

  async function triggerInstall() {
    if (isAlreadyInstalled()) {
      hideBanner();
      return;
    }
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
    // Show guided instructions (iOS Safari or browser menu fallback)
    showGuideModal();
  }

  // 4. Floating Daily Install Pop-up Banner
  var bannerEl = null;

  function hideBanner() {
    if (bannerEl) {
      bannerEl.classList.remove('show');
      setTimeout(function () {
        if (bannerEl && bannerEl.parentNode) bannerEl.parentNode.removeChild(bannerEl);
        bannerEl = null;
      }, 220);
    }
  }

  function showBanner() {
    if (isAlreadyInstalled() || bannerEl) return;

    var ios = isIOSDevice();
    bannerEl = document.createElement('div');
    bannerEl.id = 'fmPwaBanner';
    bannerEl.setAttribute('role', 'dialog');
    bannerEl.setAttribute('aria-label', t('installTitle', 'Install App'));

    var style = document.getElementById('fmPwaStyles');
    if (!style) {
      style = document.createElement('style');
      style.id = 'fmPwaStyles';
      style.textContent =
        '#fmPwaBanner{' +
        'position:fixed;bottom:1rem;right:1rem;left:1rem;max-width:410px;margin-left:auto;z-index:1080;' +
        'background:var(--bs-body-bg,#fff);color:var(--bs-body-color,#111);' +
        'border:1px solid var(--bs-border-color,rgba(0,0,0,.12));border-radius:1.15rem;' +
        'box-shadow:0 18px 42px rgba(0,0,0,.18);padding:1rem;opacity:0;transform:translateY(16px);' +
        'transition:opacity .22s ease,transform .22s ease;}' +
        '#fmPwaBanner.show{opacity:1;transform:translateY(0);}' +
        '@media(max-width:575.98px){#fmPwaBanner{left:.75rem;right:.75rem;bottom:.75rem;margin:0 auto;}}' +
        '#fmOfflinePill{position:fixed;bottom:1rem;left:1rem;z-index:1075;display:none;}';
      document.head.appendChild(style);
    }

    var actionText = ios
      ? t('iosHowTo', 'Tap Share -> Add to Home Screen')
      : t('installBtn', 'Install App');

    var subText = ios
      ? t('iosDesc', 'Add to your home screen for full-screen chat & instant access.')
      : t('installDesc', 'Install as a fast mobile & tablet app with offline support.');

    bannerEl.innerHTML =
      '<div class="d-flex align-items-start gap-3">' +
      '  <img src="' + appIcon + '" alt="" width="48" height="48" class="rounded-3 flex-shrink-0 shadow-sm" style="object-fit:cover;">' +
      '  <div class="min-w-0 flex-grow-1">' +
      '    <div class="d-flex align-items-center justify-content-between gap-2">' +
      '      <div class="fw-bold text-truncate">' + escapeHtml(siteName) + '</div>' +
      '      <button type="button" class="btn-close btn-sm" data-pwa-dismiss aria-label="Close"></button>' +
      '    </div>' +
      '    <div class="small text-body-secondary mt-1">' + escapeHtml(subText) + '</div>' +
      '    <div class="d-flex flex-wrap align-items-center gap-2 mt-3">' +
      '      <button type="button" class="btn btn-primary btn-sm rounded-pill px-3 fw-semibold" data-pwa-accept>' +
      '        <i class="bi bi-download me-1"></i>' + escapeHtml(actionText) +
      '      </button>' +
      '      <button type="button" class="btn btn-light btn-sm rounded-pill px-3 text-body-secondary" data-pwa-dismiss>' +
             escapeHtml(t('later', 'Later')) +
      '      </button>' +
      '    </div>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(bannerEl);
    requestAnimationFrame(function () {
      if (bannerEl) bannerEl.classList.add('show');
    });

    bannerEl.querySelector('[data-pwa-accept]').addEventListener('click', function () {
      triggerInstall();
    });
    bannerEl.querySelectorAll('[data-pwa-dismiss]').forEach(function (el) {
      el.addEventListener('click', function () {
        hideBanner();
      });
    });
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
          '<li>' + escapeHtml(t('browserStep1', 'Open this website directly in Chrome, Edge, or Samsung Internet (not inside an embedded preview).')) + '</li>' +
          '<li>' + escapeHtml(t('browserStep2', 'Tap the browser menu icon or the Install icon in the address bar.')) + '</li>' +
          '<li>' + escapeHtml(t('browserStep3', 'Tap "Install App" or "Add to Home Screen".')) + '</li>' +
        '</ol>';

    modal.innerHTML =
      '<div class="modal-dialog modal-dialog-centered">' +
      '  <div class="modal-content border-0 shadow-lg rounded-4">' +
      '    <div class="modal-header border-0 pb-0">' +
      '      <h6 class="modal-title fw-bold d-flex align-items-center gap-2">' +
      '        <img src="' + appIcon + '" width="28" height="28" class="rounded-2" alt="">' +
             escapeHtml(t('installTitle', 'Install Application')) +
      '      </h6>' +
      '      <button type="button" class="btn-close" data-bs-dismiss="modal"></button>' +
      '    </div>' +
      '    <div class="modal-body">' +
             stepsHtml +
      '      <div class="d-flex justify-content-between align-items-center gap-2 pt-2 border-top">' +
      '        <button type="button" class="btn btn-outline-success btn-sm rounded-pill" id="fmMarkInstalledBtn">' +
      '          <i class="bi bi-check2-circle me-1"></i>' + escapeHtml(t('alreadyInstalled', 'I Already Installed It')) +
      '        </button>' +
      '        <button type="button" class="btn btn-primary btn-sm rounded-pill px-3" data-bs-dismiss="modal">' +
                 escapeHtml(t('close', 'Close')) +
      '        </button>' +
      '      </div>' +
      '    </div>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(modal);
    var bsModal = window.bootstrap ? new window.bootstrap.Modal(modal) : null;
    modal.querySelector('#fmMarkInstalledBtn').addEventListener('click', function () {
      markInstalled();
      if (bsModal) bsModal.hide();
    });
    modal.addEventListener('hidden.bs.modal', function () {
      modal.remove();
    });
    if (bsModal) bsModal.show();
  }

  function maybeShowDailyBanner(forceFromPrompt) {
    if (isAlreadyInstalled()) return;
    if (bannerEl) return;

    // Limit to 5 pop-up banners per day, max 1 per tab/visit session
    try {
      if (!forceFromPrompt && sessionStorage.getItem(SESSION_KEY) === '1') {
        return;
      }
    } catch (e) {}

    var state = getDailyState();
    if (state.count >= MAX_DAILY_SHOWS) return;

    try {
      if (sessionStorage.getItem(SESSION_KEY) === '1') return;
      sessionStorage.setItem(SESSION_KEY, '1');
    } catch (e) {}

    incrementDailyCount();
    showBanner();
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 5. Offline State Indicator
  function initOfflineIndicator() {
    var pill = document.createElement('div');
    pill.id = 'fmOfflinePill';
    pill.className = 'badge text-bg-warning px-3 py-2 rounded-pill shadow d-flex align-items-center gap-2';
    pill.innerHTML = '<i class="bi bi-wifi-off"></i><span>' + escapeHtml(t('offlineMsg', 'Offline Mode — Cached view')) + '</span>';
    document.body.appendChild(pill);

    function syncOnline() {
      pill.style.display = navigator.onLine ? 'none' : 'inline-flex';
    }
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    syncOnline();
  }

  document.addEventListener('DOMContentLoaded', function () {
    syncInstallButtons();
    initOfflineIndicator();

    document.querySelectorAll('[data-pwa-install-btn]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        triggerInstall();
      });
    });

    // Trigger daily install banner shortly after load (up to 5x/day, never after install)
    setTimeout(function () {
      maybeShowDailyBanner(false);
    }, 900);
  });
})();
