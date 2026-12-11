// Groq Whisper controls share the existing API settings save/load lifecycle (via window.ttsSettings).
(function () {
  'use strict';
  const get = id => document.getElementById(id);
  const say = (id, value) => { if (get(id)) get(id).textContent = value; };
  const apiKeys = { 'groq-api-key': 'groqApiKey', 'groq-base-url': 'groqBaseUrl', 'groq-model-input': 'groqTranscriptionModel' };
  function readApi() {
    return { groqSttAllChats: get('groq-all-chats-switch')?.checked ?? (state.apiConfig.groqSttAllChats === true),
      ...Object.fromEntries(Object.entries(apiKeys)
      .map(([id, key]) => [key, get(id)?.value.trim() ?? state.apiConfig[key] ?? window.groqStt.defaults[key]])
      .map(([key, value]) => [key, value || (key === 'groqApiKey' ? '' : window.groqStt.defaults[key])])) };
  }
  const currentApi = () => ({ ...state.apiConfig, ...readApi() });
  const storedApi = () => ({ ...window.groqStt.defaults, ...state.apiConfig });
  function loadApi() {
    const api = storedApi();
    for (const [id, key] of Object.entries(apiKeys)) if (get(id)) get(id).value = api[key];
    if (get('groq-model-select')) get('groq-model-select').value = api.groqTranscriptionModel;
    if (get('groq-all-chats-switch')) get('groq-all-chats-switch').checked = api.groqSttAllChats === true;
    bind();
  }
  function action(id, status, run) {
    const button = get(id); if (!button || button.dataset.groqBound) return;
    button.dataset.groqBound = '1';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await run(); } catch (error) { if (error.name !== 'AbortError') say(status, error.message || '操作失败'); }
      finally { button.disabled = false; }
    });
  }
  function change(id, run) {
    const node = get(id); if (!node || node.dataset.groqBound) return; node.dataset.groqBound = '1'; node.addEventListener('change', run);
  }
  function bind() {
    action('groq-key-show', 'groq-api-status', () => { const node = get('groq-api-key'); node.type = node.type === 'password' ? 'text' : 'password'; get('groq-key-show').textContent = node.type === 'password' ? '显示' : '隐藏'; });
    action('groq-key-clear', 'groq-api-status', () => { get('groq-api-key').value = ''; say('groq-api-status', '已清空输入，保存 API 设置后生效。'); });
    change('groq-model-select', () => { get('groq-model-input').value = get('groq-model-select').value; });
    action('groq-connect-test', 'groq-api-status', async () => {
      await window.groqStt.check(currentApi());
      say('groq-api-status', '连接成功，Groq Key 可用。打开「全部聊天默认用 Groq 转文字」并保存 API 设置，所有聊天都会用 Groq 转文字。');
    });
  }
  window.groqSttSettings = { readApi, loadApi };
})();
