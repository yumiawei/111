// Groq Whisper speech-to-text through its OpenAI-compatible transcription route.
(function () {
  'use strict';
  const defaults = {
    groqApiKey: '', groqBaseUrl: 'https://api.groq.com/openai/v1',
    groqTranscriptionModel: 'whisper-large-v3-turbo', groqSttAllChats: false
  };
  function endpoint(value, path) {
    const raw = String(value || defaults.groqBaseUrl).trim().replace(/\/+$/, '');
    if (!raw) throw new Error('Groq 接口地址为空，请在 API 设置里填写');
    let url;
    try { url = new URL(raw); } catch (_) { throw new Error('Groq 接口地址格式不正确，请检查 API 设置'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error('Groq 接口地址需要是有效的 HTTP/HTTPS 地址');
    }
    // Accept the API root, or a pasted full endpoint, without duplicating the path.
    if (!url.pathname.endsWith(path)) url.pathname = url.pathname.replace(/\/+$/, '') + path;
    return url.href;
  }
  function resolveKey(api) {
    const configured = api?.groqApiKey || '';
    return typeof getRandomValue === 'function' ? getRandomValue(configured) : configured;
  }
  async function errorDetail(response) {
    let detail = `HTTP ${response.status}`;
    try {
      const data = await response.json();
      detail = data?.error?.message || data?.message || detail;
    } catch (_) { /* Keep the status code. */ }
    return detail;
  }
  async function transcribe(api, blob, signal) {
    if (!blob?.size) throw new Error('Groq 转写音频为空，原声仍然保留');
    const config = api || {};
    const apiKey = resolveKey(config);
    if (!apiKey) throw new Error('尚未填写 Groq API Key，请到 设置 → API 设置 →「Groq 语音转文字」里填写（原声仍然保留）');
    const type = String(blob.type || '').toLowerCase();
    const extension = /wav/.test(type) ? 'wav' : /mpeg|mp3/.test(type) ? 'mp3'
      : /mp4|m4a|aac/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg'
      : /flac/.test(type) ? 'flac' : 'webm';
    const form = new FormData();
    form.append('file', blob, 'recording.' + extension);
    form.append('model', config.groqTranscriptionModel || defaults.groqTranscriptionModel);
    form.append('response_format', 'json');
    let response;
    try {
      response = await fetch(endpoint(config.groqBaseUrl, '/audio/transcriptions'), {
        method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new Error(`Groq 转文字连接失败：${error.message || '网络不可用'}（原声仍然保留）`);
    }
    if (!response.ok) throw new Error(`Groq 转文字失败：${await errorDetail(response)}（原声仍然保留）`);
    const data = await response.json().catch(() => null);
    if (!String(data?.text || '').trim()) throw new Error('Groq 转写未返回文字，原声仍然保留');
    return data.text.trim();
  }
  async function check(api) {
    const config = api || {};
    const apiKey = resolveKey(config);
    if (!apiKey) throw new Error('尚未填写 Groq API Key');
    let response;
    try {
      response = await fetch(endpoint(config.groqBaseUrl, '/models'), { headers: { Authorization: `Bearer ${apiKey}` } });
    } catch (error) {
      throw new Error(`连接失败：${error.message || '网络不可用'}`);
    }
    if (!response.ok) throw new Error(`连接失败：${await errorDetail(response)}`);
    return true;
  }
  window.groqStt = { defaults, endpoint, transcribe, check };
})();
