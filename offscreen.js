(function () {
  const edgeDirect = self.ChromeReaderEdgeDirect;
  if (!edgeDirect) return;

  const client = edgeDirect.createDirectEdgeClient({
    chromeApi: null // Static rules.json handles headers in document context
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen') return false;

    if (msg.type === 'OFFSCREEN_SYNTHESIZE') {
      client
        .synthesize({
          text: msg.text,
          voice: msg.voice,
          rate: msg.rate,
          pitch: msg.pitch
        })
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            offline: true,
            error: (err && err.message) || 'Offscreen synthesis failed'
          })
        );
      return true;
    }
    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'cr-offscreen-stream') return;

    let controller = null;
    let disconnected = false;

    const safePost = (payload) => {
      if (disconnected) return;
      try {
        port.postMessage(payload);
      } catch {
        disconnected = true;
      }
    };

    port.onDisconnect.addListener(() => {
      disconnected = true;
      if (controller) {
        controller.abort();
        controller = null;
      }
    });

    port.onMessage.addListener(async (msg) => {
      if (!msg || !msg.text) return;
      if (controller) controller.abort();
      controller = new AbortController();

      try {
        await client.synthesizeStream({
          text: msg.text,
          voice: msg.voice,
          rate: msg.rate,
          pitch: msg.pitch,
          signal: controller.signal,
          onEvent: (ev) => safePost(ev)
        });
      } catch (err) {
        if (!disconnected && (!err || err.name !== 'AbortError')) {
          safePost({
            type: 'error',
            offline: true,
            error: (err && err.message) || 'Offscreen stream failed'
          });
        }
      }
    });
  });
})();
