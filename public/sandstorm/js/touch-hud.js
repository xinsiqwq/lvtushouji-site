'use strict';
(function (global) {
  let panel, listeners;
  let desktopLocked = false;
  let matchBound = false;
  let useBtn = null, lastUseSig = '';
  const releases = new Set();

  function cancelAll() {
    for (const release of releases) release();
  }

  function syncBodyTouchClass(show) {
    if (global.document && global.document.body && global.document.body.classList) {
      global.document.body.classList.toggle('touch-hud-active', !!show);
    }
  }

  function dispose() {
    cancelAll();
    releases.clear();
    if (listeners) listeners.abort();
    if (panel) panel.remove();
    listeners = panel = useBtn = null;
    lastUseSig = '';
    desktopLocked = false;
    matchBound = false;
    syncBodyTouchClass(false);
  }

  function isPointerLocked() {
    return !!(global.document && global.document.pointerLockElement);
  }

  function setVisible(visible) {
    matchBound = !!visible;
    const show = !!visible && !desktopLocked && !isPointerLocked();
    if (!show) cancelAll();
    if (panel) panel.hidden = !show;
    syncBodyTouchClass(show);
  }

  function isTouchDevice() {
    if (isPointerLocked() || desktopLocked) return false;
    const mm = typeof global.matchMedia === 'function' ? global.matchMedia.bind(global) : null;
    // 严格区分真手机/平板与带触屏的 Windows 笔记本：
    // 仅当主输入为粗指针且无精细悬停鼠标，或窄屏无精细指针触控设备时默认启用虚拟触屏摇杆
    if (mm && mm('(pointer: coarse) and (hover: none)').matches) return true;
    const hasFineMouse = !!(mm && mm('(pointer: fine)').matches);
    const minDim = Math.min(Number(global.innerWidth) || 0, Number(global.innerHeight) || 0);
    return !!(global.navigator?.maxTouchPoints > 0 && !hasFineMouse && minDim > 0 && minDim < 900);
  }

  function init(callbacks) {
    dispose();
    if (!global.document) return;
    listeners = new AbortController();
    const options = { signal: listeners.signal };
    panel = document.createElement('div');
    panel.id = 'touch-hud';
    panel.style.cssText = 'position:fixed;inset:env(safe-area-inset-top) env(safe-area-inset-right) ' +
      'env(safe-area-inset-bottom) env(safe-area-inset-left);pointer-events:none;z-index:8;' +
      'user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;contain:layout style paint;' +
      '--pad:clamp(88px,min(22vw,26vh),124px);--key:clamp(44px,min(11vw,11.5vh),54px);' +
      '--hud-bot:clamp(56px,15.5vh,78px);--edge-x:12px';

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
        try {
          if (typeof element.hasPointerCapture === 'function' && element.hasPointerCapture(id)) {
            element.releasePointerCapture(id);
          }
        } catch (_) { /* ignore WebView capture release errors */ }
        element.style.background = '#10233980';
        up();
      }
      releases.add(release);
      element.addEventListener('pointerdown', function (event) {
        if (active !== null || panel.hidden) return;
        event.preventDefault();
        try {
          if (typeof element.setPointerCapture === 'function') {
            element.setPointerCapture(event.pointerId);
          }
        } catch (_) { /* ignore WebView capture errors */ }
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
      let cx = 0, cy = 0, lastX = 0, lastY = 0, radius = 1;
      const knob = document.createElement('span');
      knob.style.cssText = 'position:absolute;left:30%;top:30%;height:40%;width:40%;border-radius:50%;' +
        'background:#cce8fd55;pointer-events:none;will-change:transform';
      function move(event) {
        const safeR = Math.max(1, radius || 1);
        if (look) {
          const dx = event.clientX - lastX;
          const dy = event.clientY - lastY;
          lastX = event.clientX;
          lastY = event.clientY;
          const ox = event.clientX - cx;
          const oy = event.clientY - cy;
          const dist = Math.hypot(ox, oy);
          const scale = dist > safeR ? safeR / dist : 1;
          knob.style.transform = 'translate3d(' + (ox * scale) + 'px,' + (oy * scale) + 'px,0)';
          callbacks.onLook?.(dx, dy);
        } else {
          const dx = event.clientX - cx, dy = event.clientY - cy;
          const limit = Math.max(safeR, Math.hypot(dx, dy));
          const nx = dx / limit, ny = dy / limit;
          knob.style.transform = 'translate3d(' + (nx * safeR) + 'px,' + (ny * safeR) + 'px,0)';
          movement(nx, ny);
        }
      }
      const element = control(look ? '视角' : '移动',
        (look ? 'right:calc(var(--edge-x) + var(--key) + 12px);bottom:var(--hud-bot);' : 'left:var(--edge-x);bottom:var(--hud-bot);') +
        'width:var(--pad);height:var(--pad);',
        function (event) {
          const rect = element.getBoundingClientRect();
          radius = Math.max(1, rect.width * 0.3);
          cx = look ? event.clientX : rect.left + rect.width / 2;
          cy = look ? event.clientY : rect.top + rect.height / 2;
          lastX = event.clientX;
          lastY = event.clientY;
          if (!look) move(event);
        }, move, function () {
          knob.style.transform = 'translate3d(0,0,0)';
          if (!look) movement(0, 0);
        });
      element.dataset.stick = look ? 'look' : 'move';
      element.appendChild(knob);
    }

    stick(false);
    stick(true);
    const actions = [
      ['fire', '开火', 'right:var(--edge-x);bottom:calc(var(--hud-bot) + var(--key) + 8px)'],
      ['jump', '跳跃', 'right:var(--edge-x);bottom:var(--hud-bot)'],
      ['ads', '瞄准', 'right:var(--edge-x);bottom:calc(var(--hud-bot) + 2 * var(--key) + 16px)'],
      ['reload', '换弹', 'right:calc(var(--edge-x) + var(--key) + 12px);bottom:calc(var(--hud-bot) + var(--pad) + 8px)'],
      ['crouch', '蹲下', 'left:var(--edge-x);bottom:calc(var(--hud-bot) + var(--pad) + 8px)'],
      ['use', '交互', 'right:calc(var(--edge-x) + 2 * var(--key) + 22px);bottom:calc(var(--hud-bot) + var(--pad) + 8px)'],
    ];
    for (const [action, label, position] of actions) {
      const button = control(label, position, () => buttonState(action, true), null,
        () => buttonState(action, false));
      button.dataset.action = action;
      if (action === 'use') {
        button.id = 'tbUse';
        button.style.minWidth = '48px';
        button.style.minHeight = '48px';
        useBtn = button;
      }
    }
    const switchBtn = control('切枪', 'left:calc(var(--edge-x) + var(--key) + 10px);bottom:calc(var(--hud-bot) + var(--pad) + 8px)',
      () => {
        callbacks.onSwitch?.();
        callbacks.onAction?.('switch', true);
      }, null,
      () => { callbacks.onAction?.('switch', false); });
    switchBtn.dataset.action = 'switch';
    const pauseBtn = control('暂停', 'right:10px;top:max(8px,env(safe-area-inset-top));width:44px;height:44px;font-size:12px;',
      () => {
        cancelAll();
        callbacks.onPause?.();
      }, null, () => {});
    pauseBtn.dataset.action = 'pause';
    const host = document.getElementById('hud') || document.body;
    host.appendChild(panel);
    global.addEventListener('blur', cancelAll, options);
    document.addEventListener('visibilitychange', cancelAll, options);
    // 桌面端锁鼠 / 物理键鼠交互立即隐藏触屏层；真实触摸时在未锁鼠且对局中按需唤醒
    document.addEventListener('pointerlockchange', function () {
      if (isPointerLocked()) {
        desktopLocked = true;
        cancelAll();
        if (panel) panel.hidden = true;
        syncBodyTouchClass(false);
      }
    }, options);
    global.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse') {
        desktopLocked = true;
        cancelAll();
        if (panel) panel.hidden = true;
        syncBodyTouchClass(false);
      } else if (event.pointerType === 'touch' && !isPointerLocked()) {
        desktopLocked = false;
        const hudHidden = !!(panel && panel.parentElement && panel.parentElement.classList && panel.parentElement.classList.contains('hidden'));
        if (!hudHidden && panel && matchBound) {
          panel.hidden = false;
          syncBodyTouchClass(true);
        }
      }
    }, { signal: listeners.signal, passive: true });
    global.addEventListener('keydown', function (event) {
      if (!event.isTrusted) return;
      if (event.code && (event.code.startsWith('Key') || event.code.startsWith('Digit') || event.code === 'Space')) {
        desktopLocked = true;
        cancelAll();
        if (panel) panel.hidden = true;
        syncBodyTouchClass(false);
      }
    }, { signal: listeners.signal, passive: true });
    setVisible(isTouchDevice());
  }

  function setUseContext(info) {
    if (!useBtn) return;
    let label = '交互';
    let tone = '';
    if (info && info.kind === 'gun') {
      label = info.emptyMag ? '空匣' : '换枪';
      tone = info.emptyMag ? 'warn' : 'gun';
    } else if (info && info.kind === 'defuse') {
      label = info.state === 'fail' ? '不足' : info.state === 'critical' ? '临界' : '拆弹';
      tone = info.state || 'safe';
    }
    const sig = `${label}|${tone}`;
    if (sig === lastUseSig) return;
    lastUseSig = sig;
    useBtn.textContent = label;
    useBtn.setAttribute('aria-label', label);
    useBtn.style.borderColor = tone === 'warn' || tone === 'fail'
      ? 'rgba(255,110,96,0.85)'
      : tone === 'critical'
        ? 'rgba(251,191,36,0.85)'
        : tone === 'safe'
          ? 'rgba(74,222,128,0.85)'
          : '#ffffff61';
  }

  global.TouchHud = { init, setVisible, isTouchDevice, setUseContext, dispose };
})(typeof window !== 'undefined' ? window : globalThis);
