'use strict';
// Timing and transport for a single live raid. The board stream remains open
// throughout, including while a socket is connecting or unavailable.
const TideRaidNet = (() => {
  const A = typeof module !== 'undefined' ? require('./arena') : TideArena;

  function connect(cid, run, id, receive, resend) {
    let ws = null, closed = false, inFlight = 0, watchdog, lastSend = 0, retries = 0;
    const url = '/arena?c=' + encodeURIComponent(cid) + (run ? '&run=' + encodeURIComponent(run) : '');
    function fallBack() {
      if (!ws) return;
      clearTimeout(watchdog);
      const old = ws;
      ws = null;
      old.close();
      if (!closed) queueMicrotask(resend);
    }
    function watch() {
      clearTimeout(watchdog);
      watchdog = setTimeout(fallBack, 1500);
    }
    if (run && typeof WebSocket === 'function') {
      try {
        const address = new URL(url, location.href);
        address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const socket = ws = new WebSocket(address);
        socket.onmessage = (ev) => {
          if (socket !== ws) return;
          let frame;
          try { frame = JSON.parse(ev.data); } catch { return fallBack(); }
          if (frame.run !== run || frame.id !== id) return fallBack();
          watch();
          receive(frame, performance.now());
        };
        socket.onclose = fallBack;
        watch();
      } catch { ws = null; }
    }

    function send(query, urgent) {
      if (closed) return false;
      if (ws && ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount < 4096) {
          ws.send(query);
          return true;
        }
        fallBack();
      }
      // A few requests can overlap. Reserve capacity for a stop or attack.
      if (!urgent && inFlight >= 3) return false;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 1200);
      const request = ++lastSend;
      inFlight++;
      fetch(url + '&i=' + id + query, { method: 'POST', cache: 'no-store', signal: ctl.signal })
        .catch(() => null).then((response) => {
          clearTimeout(timer);
          inFlight--;
          if (closed || request !== lastSend) return;
          if (response?.ok) retries = 0;
          else if ((!response || response.status >= 500) && retries < 3) {
            // Only retry a lost destination. Never repeat an attack.
            setTimeout(() => { if (!closed && request === lastSend) resend(); }, 150 * ++retries);
          }
        });
      return true;
    }

    return { cid, send, get ordered() { return !!ws && ws.readyState === WebSocket.OPEN; }, close() { closed = true; fallBack(); } };
  }

  // Keep just over one tick of interpolation on a steady connection. Allow
  // extra room for the slowest arrivals in the last second, ignoring outliers.
  function delay(lags) {
    const sorted = lags.slice().sort((a, b) => a - b);
    const jitter = sorted[Math.floor((sorted.length - 1) * 0.9)] - sorted[0];
    return Math.min(100, A.TICK_MS + 10 + jitter);
  }

  // Start from the server's position at the acknowledged command, then walk
  // through the destinations it hasn't seen yet, using the local input clock.
  function replay(me, sf, frame, inputs, now) {
    while (inputs.length && inputs[0].n < frame.ack) inputs.shift();
    const pos = { ...me, x: sf[0], y: sf[1] };
    if (!inputs.length) return pos;
    if (inputs[0].n !== frame.ack) return null; // still waiting for the first ack
    let at = Math.max(now - 300, inputs[0].at + frame.elapsed);
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      // Teleports and charges can change where the acknowledged walk ends.
      if (i === 0 && frame.control) A.aim(pos, ...frame.control.target);
      else A.aim(pos, input.x, input.y);
      const end = i + 1 < inputs.length ? inputs[i + 1].at : now;
      while (at < end) {
        const dt = Math.min(end - at, A.TICK_MS);
        A.move(pos, dt / 1000);
        at += dt;
      }
    }
    return pos;
  }

  return { connect, delay, replay };
})();
if (typeof module !== 'undefined') module.exports = TideRaidNet;
