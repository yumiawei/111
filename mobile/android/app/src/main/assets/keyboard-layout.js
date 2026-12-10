(() => {
  if (window.EPhoneAndroidKeyboard) return;

  const root = document.documentElement;
  const phone = document.getElementById('phone-screen');
  if (!phone) return;

  const chat = document.getElementById('chat-interface-screen');
  const chatMessages = document.getElementById('chat-messages');
  const composer = document.getElementById('chat-input-area');
  const viewport = window.visualViewport;
  const keyboardAttribute = 'data-ephone-android-keyboard';
  const style = document.createElement('style');
  style.textContent = `
    html[${keyboardAttribute}] #phone-screen {
      max-height: var(--ephone-keyboard-screen-height) !important;
      min-height: 0 !important;
    }
    html[${keyboardAttribute}] body.frame-mode-active {
      height: var(--ephone-keyboard-visible-bottom);
    }
    html[${keyboardAttribute}] #chat-interface-screen #chat-messages {
      flex: none;
      height: calc(100% - var(--ephone-keyboard-composer-space, 0px)) !important;
      min-height: 0;
      padding-bottom: 12px !important;
      transition: none !important;
    }
    html[${keyboardAttribute}] #douban-comment-footer {
      position: relative;
      flex-shrink: 0;
    }
    html[${keyboardAttribute}] #douban-detail-content-wrapper {
      min-height: 0;
      padding-bottom: 12px;
    }
  `;
  document.head.append(style);

  let nativeVisibleHeight = -1;
  let frame = 0;
  let reading = null;
  let lastFocused = null;
  let lastVisibleBottom = -1;

  const resizeObserver = new ResizeObserver(schedule);
  if (composer) resizeObserver.observe(composer);
  resizeObserver.observe(phone);

  function schedule() {
    if (!frame) frame = requestAnimationFrame(syncLayout);
  }

  function messagesFor(field) {
    if (field?.id === 'chat-input') return chatMessages;
    if (field?.matches('#sms-screen .sms-composer textarea')) {
      return field.closest('#sms-screen').querySelector('.sms-conversation');
    }
    if (field?.id === 'douban-comment-input') {
      return document.getElementById('douban-detail-content-wrapper');
    }
    return null;
  }

  function nearEnd(list) {
    return list.scrollHeight - list.clientHeight - list.scrollTop <= 32;
  }

  function trackReading(field) {
    const list = messagesFor(field);
    if (list === reading?.list) return;
    if (reading) resizeObserver.unobserve(reading.list);
    reading = list ? { list, height: list.clientHeight, atEnd: nearEnd(list) } : null;
    if (reading) resizeObserver.observe(reading.list);
  }

  function syncLayout() {
    frame = 0;
    const focused = document.activeElement;
    const wasOpen = root.hasAttribute(keyboardAttribute);
    const isOpen = nativeVisibleHeight >= 0;

    if (focused !== lastFocused && messagesFor(focused)) trackReading(focused);

    let visibleBottom = -1;
    if (isOpen) {
      const visualBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      visibleBottom = Math.floor(Math.min(window.innerHeight, visualBottom, nativeVisibleHeight / window.devicePixelRatio));
      const frameMode = document.body.classList.contains('frame-mode-active');
      const bodyStyle = frameMode ? getComputedStyle(document.body) : null;
      const screenInset = frameMode
        ? parseFloat(bodyStyle.paddingTop) + parseFloat(bodyStyle.paddingBottom)
        : Math.max(0, phone.getBoundingClientRect().top);
      root.style.setProperty('--ephone-keyboard-visible-bottom', `${visibleBottom}px`);
      root.style.setProperty('--ephone-keyboard-screen-height', `${Math.max(0, visibleBottom - screenInset)}px`);
      root.setAttribute(keyboardAttribute, '');

      if (chat?.classList.contains('active') && chatMessages && composer) {
        const composerSpace = Math.ceil(chat.getBoundingClientRect().bottom - composer.getBoundingClientRect().top);
        chat.style.setProperty('--ephone-keyboard-composer-space', `${Math.max(0, composerSpace)}px`);
      }
    } else if (wasOpen) {
      root.removeAttribute(keyboardAttribute);
    }

    if (reading?.list.isConnected && reading.list.closest('.screen.active')) {
      const height = reading.list.clientHeight;
      if ((isOpen || wasOpen) && (isOpen !== wasOpen || height !== reading.height) && reading.atEnd) {
        reading.list.scrollTop = reading.list.scrollHeight;
      }
      reading.height = height;
    }

    if (isOpen && (visibleBottom !== lastVisibleBottom || focused !== lastFocused) &&
        focused?.matches('textarea, input, [contenteditable="true"]') && !messagesFor(focused) &&
        focused.getBoundingClientRect().bottom > visibleBottom) {
      focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    lastFocused = focused;
    lastVisibleBottom = visibleBottom;
  }

  document.addEventListener('focusin', (event) => {
    // Capture the list before the keyboard can change its height.
    if (messagesFor(event.target)) {
      trackReading(event.target);
      if (reading && !root.hasAttribute(keyboardAttribute)) reading.atEnd = nearEnd(reading.list);
    }
    schedule();
  });
  document.addEventListener('scroll', (event) => {
    if (reading && event.target === reading.list && reading.list.clientHeight === reading.height) {
      reading.atEnd = nearEnd(reading.list);
    }
  }, { capture: true, passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  viewport?.addEventListener('resize', schedule, { passive: true });
  viewport?.addEventListener('scroll', schedule, { passive: true });

  window.EPhoneAndroidKeyboard = (height) => {
    nativeVisibleHeight = height;
    schedule();
  };
})();
