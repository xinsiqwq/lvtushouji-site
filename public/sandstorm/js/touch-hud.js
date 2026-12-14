'use strict';
(function (global) {
  let panel, listeners;
  const releases = new Set();

  function cancelAll() {
    for (const release of releases) release();
  }

  function dispose() {
    cancelAll();
    releases.clear();
    if (listeners) listeners.abort();
    if (panel) panel.remove();
    listeners = panel = null;
  }

  function setVisible(visible) {
    if (!visible) cancelAll();
    if (panel) panel.hidden = !visible;
  }

  function isTouchDevice() {
    return !!(global.navigator?.maxTouchPoints > 0 || global.matchMedia?.('(any-pointer: coarse)').matches);
  }

  function init(callbacks) {
    dispose();
    if (!global.document) return;
    listeners = new AbortController();
    const options = { signal: listeners.signal };
    panel = document.createElement('div');
    panel.id = 'touch-hud';
    panel.style.cssText = 'position:fixed;inset:env(safe-area-inset-top) env(safe-area-inset-right) ' +
      'env(safe-area-inset-bottom) env(safe-area-inset-left);pointer-events:none;z-index:120;' +
      'user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;contain:layout style paint;' +
      '--pad:clamp(92px,min(26vw,34vh),146px);--key:clamp(42px,min(12vw,14vh),62px)';

    // The classic client consumes bind states. Track only keys this pad pressed
    // so that releasing a pointer does not cancel a held physical key.
    const input = typeof Input !== 'undefined' && Input.codeFor && !Input.touchActions ? Input : null;
    const held = new Map();
    function bind(action, pressed) {
      if (!input || pressed === held.has(action)) return;
      const code = pressed
        ? (action === 'fire' ? 'Mouse0' : action === 'ads' ? 'Mouse2' : input.codeFor(action))
        : held.get(action);
      if (!code) return;
      const mouse = /^Mouse([0-4])$/.exec(code);
      if (mouse) {
        const index = Number(mouse[1]);
        if (pressed && input.mouse[index]) return;
        input.mouse[index] = pressed;
        (pressed ? input.mPressed : input.mReleased)[index] = true;
      } else if (pressed) {
        if (input.down.has(code)) return;
        input.down.add(code);
        input.pressed.add(code);
      } else input.down.delete(code);
      if (pressed) held.set(action, code);
      else held.delete(action);
    }
    function movement(nx, ny) {
      callbacks.onMove?.(nx, ny);
      bind('left', nx < -0.3);
      bind('right', nx > 0.3);
      bind('fwd', ny < -0.3);
      bind('back', ny > 0.3);
    }
    function buttonState(action, pressed) {
      callbacks.onAction?.(action, pressed);
      bind(action === 'crouch' ? 'duck' : action, pressed);
    }

    function control(label, position, down, move, up) {
      const element = document.createElement('button');
      element.type = 'button';
      element.setAttribute('aria-label', label);
      element.style.cssText = 'position:absolute;pointer-events:auto;touch-action:none;user-select:none;' +
        'border-radius:50%;border:1px solid #ffffff61;background:#10233980;color:#fff;' +
        'width:var(--key);height:var(--key);font:600 13px system-ui;padding:0;' + position;
      element.textContent = label;
      let active = null;
      function release(event) {
        if (active === null || (event && event.pointerId !== active)) return;
        const id = active;
        active = null;
        if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
        element.style.background = '#10233980';
        up();
      }
      releases.add(release);
      element.addEventListener('pointerdown', function (event) {
        if (active !== null || panel.hidden) return;
        event.preventDefault();
        element.setPointerCapture(event.pointerId);
        active = event.pointerId;
        element.style.background = '#387da0bd';
        down(event);
      }, options);
      element.addEventListener('pointermove', function (event) {
        if (move && active === event.pointerId) move(event);
      }, options);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        element.addEventListener(type, release, options);
      }
      panel.appendChild(element);
      return element;
    }

    function stick(look) {
      let x, y, radius;
      const knob = document.createElement('span');
      knob.style.cssText = 'position:absolute;left:30%;top:30%;height:40%;width:40%;border-radius:50%;' +
        'background:#cce8fd55;pointer-events:none;will-change:transform';
      function move(event) {
        const dx = event.clientX - x, dy = event.clientY - y;
        const limit = Math.max(radius, Math.hypot(dx, dy));
        const nx = dx / limit, ny = dy / limit;
        knob.style.transform = 'translate3d(' + nx * radius + 'px,' + ny * radius + 'px,0)';
        if (look) {
          callbacks.onLook?.(dx, dy);
          x = event.clientX;
          y = event.clientY;
        } else movement(nx, ny);
      }
      const element = control(look ? '视角' : '移动',
        (look ? 'right:calc(var(--key) + 20px);' : 'left:5%;') +
        'bottom:8%;width:var(--pad);height:var(--pad);',
        function (event) {
          const rect = element.getBoundingClientRect();
          radius = rect.width * 0.3;
          x = look ? event.clientX : rect.left + rect.width / 2;
          y = look ? event.clientY : rect.top + rect.height / 2;
          if (!look) move(event);
        }, move, function () {
          knob.style.transform = 'translate3d(0,0,0)';
          if (!look) movement(0, 0);
        });
      element.appendChild(knob);
    }

    stick(false);
    stick(true);
    const actions = [
      ['fire', '开火', 'right:10px;bottom:calc(8% + var(--key) + 8px)'],
      ['jump', '跳跃', 'right:10px;bottom:8%'],
      ['ads', '瞄准', 'right:10px;bottom:calc(8% + 2 * var(--key) + 16px)'],
      ['reload', '换弹', 'right:calc(var(--key) + 24px);bottom:calc(8% + var(--pad) + 10px)'],
      ['crouch', '蹲下', 'left:5%;bottom:calc(8% + var(--pad) + 10px)'],
    ];
    for (const [action, label, position] of actions) {
      const button = control(label, position, () => buttonState(action, true), null,
        () => buttonState(action, false));
      button.dataset.action = action;
    }
    document.body.appendChild(panel);
    global.addEventListener('blur', cancelAll, options);
    document.addEventListener('visibilitychange', cancelAll, options);
    setVisible(isTouchDevice());
  }

  global.TouchHud = { init, setVisible, isTouchDevice, dispose };
})(typeof window !== 'undefined' ? window : globalThis);
