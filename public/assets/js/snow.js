(function () {
  var cfg = window.__SNOW_CONFIG__ || {};
  if (!cfg.active) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (localStorage.getItem('fm_snow_muted') === '1') return;

  var canvas = document.createElement('canvas');
  canvas.id = 'fmSnowCanvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1065;';
  document.body.appendChild(canvas);

  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var intensityMap = { gentle: 36, medium: 70, festive: 120 };
  var count = intensityMap[cfg.intensity] || 70;
  var w = (canvas.width = window.innerWidth);
  var h = (canvas.height = window.innerHeight);

  function resize() {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resize);

  var flakes = [];
  for (var i = 0; i < count; i++) {
    flakes.push({
      x: Math.random() * w,
      y: Math.random() * h,
      r: Math.random() * 3.2 + 1.2,
      vy: Math.random() * 1.1 + 0.45,
      vx: (Math.random() - 0.5) * 0.5,
      sway: Math.random() * Math.PI * 2,
      alpha: Math.random() * 0.55 + 0.35,
    });
  }

  var rafId = null;
  function draw() {
    ctx.clearRect(0, 0, w, h);
    var isDark = document.documentElement.getAttribute('data-bs-theme') === 'dark';

    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.sway += 0.015;
      f.y += f.vy;
      f.x += f.vx + Math.sin(f.sway) * 0.35;

      if (f.y > h + 8) {
        f.y = -8;
        f.x = Math.random() * w;
      }
      if (f.x > w + 8) f.x = -8;
      if (f.x < -8) f.x = w + 8;

      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = isDark
        ? 'rgba(255, 255, 255, ' + f.alpha + ')'
        : 'rgba(130, 178, 235, ' + (f.alpha * 0.85) + ')';
      ctx.fill();
    }
    rafId = requestAnimationFrame(draw);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    } else if (!document.hidden && !rafId) {
      rafId = requestAnimationFrame(draw);
    }
  });

  rafId = requestAnimationFrame(draw);
})();
