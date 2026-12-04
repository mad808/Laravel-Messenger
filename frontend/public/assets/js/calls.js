(function () {
  if (!window.__AUTH_USER_ID__ || !window.fmRealtime) return;

  var modalEl = document.getElementById('fmCallModal');
  if (!modalEl) return;

  var pc = null;
  var localStream = null;
  var activeConvId = 0;
  var peerUserId = 0;
  var activeCallType = 'audio';
  var pendingOffer = null;
  var micMuted = false;
  var camOff = false;
  var callTimer = null;
  var callSec = 0;
  var ringInterval = null;
  var iceQueue = [];

  var ui = {
    avatar: document.getElementById('callPeerAvatar'),
    name: document.getElementById('callPeerName'),
    status: document.getElementById('callStatus'),
    remoteVideo: document.getElementById('callRemoteVideo'),
    localVideo: document.getElementById('callLocalVideo'),
    audioOnlyBox: document.getElementById('callAudioPlaceholder'),
    btnAcceptAudio: document.getElementById('callAcceptAudio'),
    btnAcceptVideo: document.getElementById('callAcceptVideo'),
    btnDecline: document.getElementById('callDecline'),
    btnMute: document.getElementById('callToggleMute'),
    btnCam: document.getElementById('callToggleCam'),
    btnHangup: document.getElementById('callHangup'),
    incomingGroup: document.getElementById('callIncomingActions'),
    activeGroup: document.getElementById('callActiveActions'),
  };

  var bsModal = null;
  function getModal() {
    if (!bsModal && window.bootstrap) bsModal = new bootstrap.Modal(modalEl, { backdrop: 'static', keyboard: false });
    return bsModal;
  }

  function playRingChime() {
    stopRing();
    var beep = function () {
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        var ctx = new Ctx();
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, ctx.currentTime);
        osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.16);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.48);
        setTimeout(function () { ctx.close().catch(function () {}); }, 600);
      } catch (e) {}
    };
    beep();
    ringInterval = setInterval(beep, 2200);
  }

  function stopRing() {
    if (ringInterval) { clearInterval(ringInterval); ringInterval = null; }
  }

  function startTimer() {
    if (callTimer) clearInterval(callTimer);
    callSec = 0;
    callTimer = setInterval(function () {
      callSec++;
      var m = String(Math.floor(callSec / 60)).padStart(2, '0');
      var s = String(callSec % 60).padStart(2, '0');
      ui.status.textContent = (activeCallType === 'video' ? 'Video Call · ' : 'Voice Call · ') + m + ':' + s;
    }, 1000);
  }

  function cleanupCall(closeModal) {
    stopRing();
    if (callTimer) { clearInterval(callTimer); callTimer = null; }
    if (pc) {
      try { pc.close(); } catch (e) {}
      pc = null;
    }
    if (localStream) {
      localStream.getTracks().forEach(function (t) { t.stop(); });
      localStream = null;
    }
    if (ui.remoteVideo) ui.remoteVideo.srcObject = null;
    if (ui.localVideo) { ui.localVideo.srcObject = null; ui.localVideo.classList.add('d-none'); }
    pendingOffer = null;
    iceQueue = [];
    micMuted = false;
    camOff = false;
    activeConvId = 0;
    peerUserId = 0;
    if (closeModal && getModal()) getModal().hide();
  }

  function createPeerConnection() {
    var peer = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    peer.onicecandidate = function (ev) {
      if (ev.candidate && activeConvId) {
        window.fmRealtime.send('call:ice', {
          conversationId: activeConvId,
          targetUserId: peerUserId,
          candidate: ev.candidate,
        });
      }
    };
    peer.ontrack = function (ev) {
      if (ui.remoteVideo && ev.streams && ev.streams[0]) {
        ui.remoteVideo.srcObject = ev.streams[0];
        if (activeCallType === 'video') {
          ui.remoteVideo.classList.remove('d-none');
          ui.audioOnlyBox.classList.add('d-none');
        }
      }
    };
    peer.onconnectionstatechange = function () {
      if (peer.connectionState === 'connected') {
        stopRing();
        startTimer();
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
        ui.status.textContent = 'Call ended';
        setTimeout(function () { cleanupCall(true); }, 900);
      }
    };
    return peer;
  }

  async function acquireMedia(type) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Camera/Microphone requires HTTPS or localhost.');
    }
    var stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: type === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    });
    localStream = stream;
    if (ui.localVideo && type === 'video') {
      ui.localVideo.srcObject = stream;
      ui.localVideo.classList.remove('d-none');
    }
    return stream;
  }

  function showCallUi(mode, peerName, peerAvatar, callType) {
    ui.name.textContent = peerName || 'User';
    ui.avatar.src = peerAvatar || '/avatar/0';
    activeCallType = callType || 'audio';

    if (callType === 'video') {
      ui.remoteVideo.classList.remove('d-none');
      ui.audioOnlyBox.classList.add('d-none');
      ui.btnCam.classList.remove('d-none');
    } else {
      ui.remoteVideo.classList.add('d-none');
      ui.audioOnlyBox.classList.remove('d-none');
      ui.btnCam.classList.add('d-none');
    }

    if (mode === 'incoming') {
      ui.incomingGroup.classList.remove('d-none');
      ui.activeGroup.classList.add('d-none');
      ui.status.textContent = callType === 'video' ? 'Incoming Video Call...' : 'Incoming Voice Call...';
    } else {
      ui.incomingGroup.classList.add('d-none');
      ui.activeGroup.classList.remove('d-none');
      ui.status.textContent = mode === 'outgoing' ? 'Calling...' : 'Connecting...';
    }
    if (getModal()) getModal().show();
  }

  window.fmCalls = {
    startCall: async function (convId, targetUid, callType, peerName, peerAvatar) {
      if (pc) {
        if (window.toastr) toastr.info('A call is already active.');
        return;
      }
      activeConvId = Number(convId);
      peerUserId = Number(targetUid) || 0;
      activeCallType = callType === 'video' ? 'video' : 'audio';
      showCallUi('outgoing', peerName, peerAvatar, activeCallType);
      playRingChime();

      try {
        var stream = await acquireMedia(activeCallType);
        pc = createPeerConnection();
        stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
        var offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        window.fmRealtime.send('call:offer', {
          conversationId: activeConvId,
          targetUserId: peerUserId,
          callType: activeCallType,
          sdp: offer,
        });
      } catch (err) {
        if (window.toastr) toastr.error(err.message || 'Microphone/camera access denied.');
        cleanupCall(true);
      }
    },
  };

  async function acceptIncoming(asType) {
    if (!pendingOffer) return;
    stopRing();
    activeCallType = asType;
    showCallUi('active', pendingOffer.fromName, pendingOffer.fromAvatar, activeCallType);
    try {
      var stream = await acquireMedia(activeCallType);
      pc = createPeerConnection();
      stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
      await pc.setRemoteDescription(new RTCSessionDescription(pendingOffer.sdp));
      for (var i = 0; i < iceQueue.length; i++) {
        await pc.addIceCandidate(new RTCIceCandidate(iceQueue[i]));
      }
      iceQueue = [];
      var answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      window.fmRealtime.send('call:answer', {
        conversationId: activeConvId,
        targetUserId: peerUserId,
        sdp: answer,
      });
      pendingOffer = null;
      startTimer();
    } catch (err) {
      if (window.toastr) toastr.error(err.message || 'Could not answer call.');
      cleanupCall(true);
    }
  }

  ui.btnAcceptAudio.addEventListener('click', function () { acceptIncoming('audio'); });
  ui.btnAcceptVideo.addEventListener('click', function () { acceptIncoming('video'); });

  ui.btnDecline.addEventListener('click', function () {
    if (activeConvId) {
      window.fmRealtime.send('call:reject', { conversationId: activeConvId, targetUserId: peerUserId });
    }
    cleanupCall(true);
  });

  ui.btnHangup.addEventListener('click', function () {
    if (activeConvId) {
      window.fmRealtime.send('call:hangup', { conversationId: activeConvId, targetUserId: peerUserId });
    }
    cleanupCall(true);
  });

  ui.btnMute.addEventListener('click', function () {
    micMuted = !micMuted;
    if (localStream) localStream.getAudioTracks().forEach(function (t) { t.enabled = !micMuted; });
    ui.btnMute.innerHTML = micMuted ? '<i class="bi bi-mic-mute-fill"></i>' : '<i class="bi bi-mic-fill"></i>';
    ui.btnMute.classList.toggle('btn-danger', micMuted);
    ui.btnMute.classList.toggle('btn-light', !micMuted);
  });

  ui.btnCam.addEventListener('click', function () {
    camOff = !camOff;
    if (localStream) localStream.getVideoTracks().forEach(function (t) { t.enabled = !camOff; });
    ui.btnCam.innerHTML = camOff ? '<i class="bi bi-camera-video-off-fill"></i>' : '<i class="bi bi-camera-video-fill"></i>';
    ui.btnCam.classList.toggle('btn-danger', camOff);
    ui.btnCam.classList.toggle('btn-light', !camOff);
  });

  window.addEventListener('fm:call:offer', function (e) {
    var d = e.detail;
    if (!d || pc) return;
    activeConvId = d.conversationId;
    peerUserId = d.fromUserId;
    pendingOffer = d;
    iceQueue = [];
    showCallUi('incoming', d.fromName, d.fromAvatar, d.callType);
    playRingChime();
  });

  window.addEventListener('fm:call:answer', async function (e) {
    var d = e.detail;
    if (!d || !pc) return;
    stopRing();
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(d.sdp));
      for (var i = 0; i < iceQueue.length; i++) {
        await pc.addIceCandidate(new RTCIceCandidate(iceQueue[i]));
      }
      iceQueue = [];
      startTimer();
    } catch (err) {}
  });

  window.addEventListener('fm:call:ice', async function (e) {
    var d = e.detail;
    if (!d || !d.candidate) return;
    if (pc && pc.remoteDescription) {
      try { await pc.addIceCandidate(new RTCIceCandidate(d.candidate)); } catch (err) {}
    } else {
      iceQueue.push(d.candidate);
    }
  });

  window.addEventListener('fm:call:reject', function () {
    ui.status.textContent = 'Call declined';
    setTimeout(function () { cleanupCall(true); }, 800);
  });

  window.addEventListener('fm:call:hangup', function () {
    ui.status.textContent = 'Call ended';
    setTimeout(function () { cleanupCall(true); }, 700);
  });
})();
