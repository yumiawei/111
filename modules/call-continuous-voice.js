/**
 * 通话「连续说话」模式：一直说、停顿约 1.2 秒自动转文字发出去，不用反复点确定。
 * 录音与转写复用 voice-recording.js 的通话管线（理解方式遵循当前聊天设置）。
 * 角色生成回复或朗读（TTS）期间暂停监听，避免把角色声音录进去。
 */
(function () {
  'use strict';

  const SILENCE_MS = 1200;        // 说完后静音多久判定一段结束
  const MIN_SPEECH_MS = 500;      // 有效语音少于这个时长丢弃（防误触发）
  const SHORT_BLIP_SILENCE_MS = 2500; // 短促声响后静音这么久就丢弃重听
  const MAX_SEGMENT_MS = 55000;   // 单段上限，到点直接发送
  const IDLE_RESTART_MS = 30000;  // 一直没说话时定期重启分段，避免录音文件无限变大
  const MAX_FAILURES = 3;         // 连续转写失败这么多次自动关闭
  const SAMPLE_MS = 100;

  let enabled = false;
  let generation = 0;
  let activeMode = null; // 'voice' | 'video'
  let audioContext = null;
  let failures = 0;
  const ui = {}; // mode -> { button, status }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const callState = mode => (mode === 'video' ? window.videoCallState : window.voiceCallState);
  const isCurrent = gen => enabled && gen === generation && callState(activeMode)?.isActive;

  function notify(message, type = 'info') {
    if (typeof showToast === 'function') showToast(message, type);
    else console[type === 'error' ? 'error' : 'log'](message);
  }

  function setStatus(text) {
    for (const mode of Object.keys(ui)) {
      if (ui[mode].status) ui[mode].status.textContent = text;
    }
  }

  function refreshButtons() {
    for (const mode of Object.keys(ui)) {
      const { button } = ui[mode];
      if (!button) continue;
      const on = enabled && activeMode === mode;
      button.textContent = on ? '🎙 连续说话开着 · 点我关' : '🎙 连续说话';
      button.style.background = on ? '#d6336c' : 'rgba(240, 101, 149, 0.92)';
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (!enabled) setStatus('');
  }

  function setUserSpeakingVisual(speaking) {
    const selector = activeMode === 'video'
      ? '.participant-avatar-wrapper[data-participant-id="user"] .participant-avatar'
      : '#voice-participant-avatars-grid .participant-avatar-wrapper[data-participant-id="user"] .participant-avatar';
    document.querySelector(selector)?.classList.toggle('speaking', speaking);
  }

  function ensureAudioContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!audioContext) audioContext = new AudioContextClass();
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    return audioContext;
  }

  // 等角色回复生成完且朗读播完，才轮到她说话。
  async function waitForTurn(gen) {
    let announced = false;
    const waitStart = Date.now();
    while (isCurrent(gen)) {
      // 朗读异常卡住时不要无限等，4 分钟后照常开始听。
      if (Date.now() - waitStart > 240000) return true;
      const busy = window.isCallReplyPending?.() || window.isCallTtsBusy?.();
      if (!busy) return true;
      if (!announced) {
        setStatus('等对方说完…');
        announced = true;
      }
      await sleep(300);
    }
    return false;
  }

  /**
   * 录一段并用音量检测判定说完。
   * 返回 'send'（有有效语音）、'discard'（静音/太短，丢弃重听）、'stop'（被关掉或通话结束）。
   */
  async function recordSegment(gen) {
    const started = await window.voiceRecording.startCallRecording({ quiet: true });
    if (!started) return 'failed';
    if (!isCurrent(gen)) {
      window.voiceRecording.cancelRecording('call');
      return 'stop';
    }
    const stream = window.voiceRecording.getActiveStream?.();
    const context = ensureAudioContext();
    if (!stream || !context) {
      window.voiceRecording.cancelRecording('call');
      notify('当前浏览器不支持音量检测，连续说话用不了，可以用原来的说话按钮', 'error');
      return 'failed';
    }
    let sourceNode = null;
    let analyser = null;
    try {
      sourceNode = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      sourceNode.connect(analyser);
    } catch (error) {
      window.voiceRecording.cancelRecording('call');
      notify('麦克风音量检测启动失败，请重试', 'error');
      return 'failed';
    }
    const samples = new Float32Array(analyser.fftSize);
    const segmentStart = Date.now();
    let noiseFloor = 0.004;
    let speechMs = 0;
    let lastSpeechAt = 0;
    let aboveCount = 0;
    let speakingNow = false;
    try {
      while (isCurrent(gen)) {
        await sleep(SAMPLE_MS);
        if (!window.voiceRecording.isRecording('call')) return 'stop';
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
        const rms = Math.sqrt(sum / samples.length);
        const threshold = Math.max(0.01, noiseFloor * 3.5);
        const now = Date.now();
        if (rms > threshold) {
          aboveCount += 1;
          if (aboveCount >= 2) { // 连续两个采样点超阈值才算说话，防敲击声误触发
            speechMs += SAMPLE_MS;
            lastSpeechAt = now;
            if (!speakingNow) {
              speakingNow = true;
              setUserSpeakingVisual(true);
              setStatus('正在听你说…停顿一下就自动发');
            }
          }
        } else {
          aboveCount = 0;
          noiseFloor = Math.min(0.006, noiseFloor * 0.95 + rms * 0.05);
          if (speakingNow && now - lastSpeechAt > 400) {
            speakingNow = false;
            setUserSpeakingVisual(false);
          }
        }
        const silenceMs = lastSpeechAt ? now - lastSpeechAt : 0;
        if (speechMs >= MIN_SPEECH_MS && silenceMs >= SILENCE_MS) return 'send';
        if (speechMs > 0 && speechMs < MIN_SPEECH_MS && silenceMs >= SHORT_BLIP_SILENCE_MS) return 'discard';
        if (speechMs === 0 && now - segmentStart >= IDLE_RESTART_MS) return 'discard';
        if (now - segmentStart >= MAX_SEGMENT_MS) return speechMs >= MIN_SPEECH_MS ? 'send' : 'discard';
      }
      return 'stop';
    } finally {
      setUserSpeakingVisual(false);
      try { sourceNode.disconnect(); } catch (error) { /* Already disconnected. */ }
      try { analyser.disconnect(); } catch (error) { /* Already disconnected. */ }
    }
  }

  async function runLoop(gen) {
    failures = 0;
    while (isCurrent(gen)) {
      if (!(await waitForTurn(gen))) break;
      setStatus('正在听你说…停顿一下就自动发');
      const outcome = await recordSegment(gen);
      if (!isCurrent(gen)) break;
      if (outcome === 'stop') break;
      if (outcome === 'failed') {
        disable('连续说话没能开始录音，已关闭。检查麦克风权限后再开');
        break;
      }
      if (outcome === 'discard') {
        // 等录音真正停下再开下一段，避免撞上还没释放的录音会话。
        await window.voiceRecording.cancelRecording('call');
        continue;
      }
      setStatus('你说完了，转写中…');
      let result;
      try {
        result = await window.voiceRecording.transcribeCallClip();
      } catch (error) {
        result = { text: '', error: error?.message || '转写失败', resolvedMode: 'none' };
      }
      if (!isCurrent(gen)) break;
      if (result.text) {
        failures = 0;
        setStatus('已发出去，等对方回复…');
        try {
          if (activeMode === 'video') await window.triggerAiInCallAction(result.text);
          else await window.triggerAiInVoiceCallAction(result.text);
        } catch (error) {
          console.error('[连续说话] 发送后回复失败:', error);
        }
        continue;
      }
      if (result.resolvedMode === 'none' && !result.error) {
        disable('还没配转文字通道：去聊天详情里把语音理解方式选成 Groq 等通道，再开连续说话');
        break;
      }
      failures += 1;
      if (failures >= MAX_FAILURES) {
        disable(`连续 ${MAX_FAILURES} 次没转成文字，已关闭连续说话。检查一下聊天详情里的理解方式设置`);
        break;
      }
      setStatus(`这句没转成文字${result.error ? `（${result.error}）` : ''}，继续听你说…`);
      await sleep(800);
    }
    if (gen === generation && enabled && !callState(activeMode)?.isActive) {
      // 通话已结束：静默关闭，释放麦克风。
      enabled = false;
      window.voiceRecording?.cancelRecording('call');
      refreshButtons();
    }
  }

  function disable(message) {
    if (!enabled) return;
    enabled = false;
    generation += 1;
    window.voiceRecording?.cancelRecording('call');
    setUserSpeakingVisual(false);
    refreshButtons();
    if (message) notify(message, 'error');
  }

  function enable(mode) {
    const state = callState(mode);
    if (!state?.isActive) {
      notify('先接通通话再开连续说话', 'error');
      return;
    }
    if (!state.isUserParticipating) {
      notify('先加入通话再开连续说话', 'error');
      return;
    }
    if (!window.voiceRecording?.transcribeCallClip) {
      notify('语音组件尚未加载，请刷新页面再试', 'error');
      return;
    }
    if (window.voiceRecording.isRecording('call')) {
      notify('正在录音中，先结束这一段再开连续说话', 'error');
      return;
    }
    ensureAudioContext(); // 在点击手势里创建/恢复，满足浏览器自动播放限制
    activeMode = mode;
    enabled = true;
    generation += 1;
    refreshButtons();
    notify('连续说话开了：直接说，停顿一下就自动发出去');
    runLoop(generation);
  }

  function toggle(mode) {
    if (enabled && activeMode === mode) {
      disable();
      notify('连续说话关了');
      return;
    }
    if (enabled) disable();
    enable(mode);
  }

  function injectUi(mode, screenId) {
    const screen = document.getElementById(screenId);
    if (!screen || ui[mode]) return;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;left:50%;bottom:138px;transform:translateX(-50%);z-index:101;' +
      'display:flex;flex-direction:column;align-items:center;gap:6px;pointer-events:none;';
    const button = document.createElement('button');
    button.type = 'button';
    button.style.cssText = 'pointer-events:auto;padding:9px 18px;border:none;border-radius:999px;' +
      'background:rgba(240,101,149,0.92);color:#fff;font-size:14px;font-weight:bold;cursor:pointer;' +
      'box-shadow:0 4px 14px rgba(0,0,0,0.35);white-space:nowrap;';
    button.addEventListener('click', () => toggle(mode));
    const status = document.createElement('div');
    status.style.cssText = 'font-size:13px;color:#ffd6e7;text-shadow:0 1px 4px rgba(0,0,0,0.8);' +
      'max-width:86vw;text-align:center;line-height:1.4;';
    wrap.append(button, status);
    screen.appendChild(wrap);
    ui[mode] = { button, status };
    refreshButtons();
  }

  function init() {
    injectUi('voice', 'voice-call-screen');
    injectUi('video', 'video-call-screen');
    // 挂断立即关连续模式、释放麦克风。
    for (const id of ['voice-hang-up-btn', 'hang-up-btn']) {
      document.getElementById(id)?.addEventListener('click', () => disable());
    }
    // 连续模式开着时拦截手动说话按钮，避免抢同一段录音。
    for (const [id, mode] of [['voice-user-speak-btn', 'voice'], ['user-speak-btn', 'video']]) {
      document.getElementById(id)?.addEventListener('click', event => {
        if (enabled && activeMode === mode) {
          event.preventDefault();
          event.stopImmediatePropagation();
          notify('连续说话开着呢，直接说就行；想打字先点粉色按钮关掉它');
        }
      }, true);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.callContinuousVoice = {
    toggle,
    disable: () => disable(),
    isEnabled: () => enabled
  };

  window.addEventListener('pagehide', event => {
    if (!event.persisted) disable();
  });
})();
