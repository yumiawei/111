// Bailian Omni controls share the existing API settings save/load lifecycle (via window.ttsSettings).
(function () {
  'use strict';
  const get = id => document.getElementById(id);
  const say = (id, value) => { if (get(id)) get(id).textContent = value; };
  const apiKeys = { 'bailian-api-key': 'bailianApiKey', 'bailian-base-url': 'bailianBaseUrl', 'bailian-model-input': 'bailianOmniModel', 'bailian-tts-model': 'bailianTtsModel', 'bailian-tts-voice': 'bailianTtsVoice' };
  function readApi() {
    return Object.fromEntries(Object.entries(apiKeys)
      .map(([id, key]) => [key, get(id)?.value.trim() ?? state.apiConfig[key] ?? window.bailianOmni.defaults[key]])
      .map(([key, value]) => [key, value || (key === 'bailianApiKey' ? '' : window.bailianOmni.defaults[key])]));
  }
  const currentApi = () => ({ ...state.apiConfig, ...readApi() });
  const storedApi = () => { const api = { ...window.bailianOmni.defaults, ...state.apiConfig }; if (api.bailianOmniModel === 'qwen3.5-omni-flash') api.bailianOmniModel = window.bailianOmni.defaults.bailianOmniModel; return api; };
  function loadApi() {
    const api = storedApi();
    for (const [id, key] of Object.entries(apiKeys)) if (get(id)) get(id).value = api[key];
    bind();
  }
  function action(id, status, run) {
    const button = get(id); if (!button || button.dataset.bailianBound) return;
    button.dataset.bailianBound = '1';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await run(); } catch (error) { if (error.name !== 'AbortError') say(status, error.message || '操作失败'); }
      finally { button.disabled = false; }
    });
  }
  function bind() {
    action('bailian-key-show', 'bailian-api-status', () => { const node = get('bailian-api-key'); node.type = node.type === 'password' ? 'text' : 'password'; get('bailian-key-show').textContent = node.type === 'password' ? '显示' : '隐藏'; });
    action('bailian-key-clear', 'bailian-api-status', () => { get('bailian-api-key').value = ''; say('bailian-api-status', '已清空输入，保存 API 设置后生效。'); });
    action('bailian-connect-test', 'bailian-api-status', async () => {
      await window.bailianOmni.check(currentApi());
      say('bailian-api-status', '连接成功，百炼 Key 可用。保存 API 设置后，在聊天详情的「角色理解方式」里选择「百炼音频理解」即可使用。');
    });
  }
  window.bailianOmniSettings = { readApi, loadApi };
})();
