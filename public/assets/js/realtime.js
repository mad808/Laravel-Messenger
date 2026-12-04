(function () {
  if (!window.__AUTH_USER_ID__) return;

  var ws = null;
  var retryDelay = 1200;
  var closedByPage = false;

  function connect() {
    if (closedByPage) return;
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(proto + location.host + '/ws');

    ws.onopen = function () {
      retryDelay = 1200;
      window.dispatchEvent(new CustomEvent('fm:ws:open'));
    };

    ws.onmessage = function (ev) {
      try {
        var msg = JSON.parse(ev.data);
        if (!msg || !msg.event) return;
        window.dispatchEvent(new CustomEvent('fm:' + msg.event, { detail: msg.data }));

        if (msg.event === 'notification:new' && window.toastr) {
          toastr.info(msg.data.body || '', msg.data.title || 'Notification');
        }
      } catch (e) {}
    };

    ws.onclose = function () {
      if (closedByPage) return;
      setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 1.5, 10000);
    };
  }

  window.fmRealtime = {
    send: function (event, data) {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({ event: event, data: data }));
      }
    },
  };

  window.addEventListener('beforeunload', function () {
    closedByPage = true;
    if (ws) ws.close();
  });

  connect();
})();
