'use strict';
let _timer = null;
self.onmessage = function (ev) {
  const cmd = ev && ev.data;
  if (cmd === 'start') {
    if (!_timer) {
      _timer = setInterval(function () {
        postMessage(0);
      }, 16);
    }
  } else if (cmd === 'stop') {
    if (_timer) {
      clearInterval(_timer);
      _timer = null;
    }
  }
};
