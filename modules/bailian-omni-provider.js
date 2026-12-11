// Bailian (DashScope) Qwen-Omni audio understanding through its OpenAI-compatible chat route.
// Unlike plain transcription, the Omni model also describes tone/emotion and whether the user is singing.
(function () {
  'use strict';
  const defaults = {
    bailianApiKey: '', bailianBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    bailianOmniModel: 'qwen3.8-omni-flash'
  };
  const PROMPT = '请直接理解这段用户语音。先忠实转写用户说出的内容；然后仅在能判断时，用简短括号补充说明语气、情绪或状态（例如开心、撒娇、疲惫、哽咽，或者是在唱歌而不是说话）。不要回答用户，不要添加多余解释。';
  function endpoint(value, path) {
    const raw = String(value || defaults.bailianBaseUrl).trim().replace(/\/+$/, '');
    if (!raw) throw new Error('百炼接口地址为空，请在 API 设置里填写');
    let url;
    try { url = new URL(raw); } catch (_) { throw new Error('百炼接口地址格式不正确，请检查 API 设置'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error('百炼接口地址需要是有效的 HTTP/HTTPS 地址');
    }
    // Accept the API root, or a pasted full endpoint, without duplicating the path.
    if (!url.pathname.endsWith(path)) url.pathname = url.pathname.replace(/\/+$/, '') + path;
    return url.href;
  }
  function resolveKey(api) {
    const configured = api?.bailianApiKey || '';
    return typeof getRandomValue === 'function' ? getRandomValue(configured) : configured;
  }
  function audioFormat(blob) {
    const type = String(blob?.type || '').toLowerCase();
    if (/wav/.test(type)) return 'wav';
    if (/mpeg|mp3/.test(type)) return 'mp3';
    if (/mp4|m4a|aac/.test(type)) return 'm4a';
    if (/ogg/.test(type)) return 'ogg';
    if (/flac/.test(type)) return 'flac';
    if (/webm/.test(type)) return 'webm';
    if (/amr/.test(type)) return 'amr';
    return 'wav';
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = String(reader.result || '').split(',')[1];
        if (base64) resolve(base64); else reject(new Error('录音读取失败'));
      };
      reader.onerror = () => reject(new Error('录音读取失败'));
      reader.readAsDataURL(blob);
    });
  }
  async function errorDetail(response) {
    let detail = `HTTP ${response.status}`;
    try {
      const data = await response.json();
      detail = data?.error?.message || data?.message || detail;
    } catch (_) { /* Keep the status code. */ }
    return detail;
  }
  function extractText(data) {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content.map(part => typeof part === 'string' ? part : (part?.text || '')).join('').trim();
    }
    return '';
  }
  async function understand(api, blob, signal) {
    if (!blob?.size) throw new Error('百炼理解音频为空，原声仍然保留');
    const config = api || {};
    const apiKey = resolveKey(config);
    if (!apiKey) throw new Error('尚未填写百炼 API Key，请到 设置 → API 设置 →「百炼音频理解」里填写（原声仍然保留）');
    let base64;
    try {
      base64 = await blobToBase64(blob);
    } catch (error) {
      throw new Error(`${error.message || '录音读取失败'}，原声仍然保留`);
    }
    const body = {
      // qwen3.5-omni-flash was the old default and has no free quota; migrate saved configs to the free model.
      model: (!config.bailianOmniModel || config.bailianOmniModel === 'qwen3.5-omni-flash') ? defaults.bailianOmniModel : config.bailianOmniModel,
      modalities: ['text'],
      stream: false,
      messages: [{
        role: 'user',
        content: [
          { type: 'input_audio', input_audio: { data: base64, format: audioFormat(blob) } },
          { type: 'text', text: PROMPT }
        ]
      }]
    };
    let response;
    try {
      response = await fetch(endpoint(config.bailianBaseUrl, '/chat/completions'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new Error(`百炼音频理解连接失败：${error.message || '网络不可用'}（原声仍然保留）`);
    }
    if (!response.ok) throw new Error(`百炼音频理解失败：${await errorDetail(response)}（原声仍然保留）`);
    const data = await response.json().catch(() => null);
    const text = extractText(data);
    if (!text) throw new Error('百炼没有返回理解结果，原声仍然保留');
    return text;
  }
  async function check(api) {
    const config = api || {};
    const apiKey = resolveKey(config);
    if (!apiKey) throw new Error('尚未填写百炼 API Key');
    let response;
    try {
      response = await fetch(endpoint(config.bailianBaseUrl, '/models'), { headers: { Authorization: `Bearer ${apiKey}` } });
    } catch (error) {
      throw new Error(`连接失败：${error.message || '网络不可用'}`);
    }
    if (!response.ok) throw new Error(`连接失败：${await errorDetail(response)}`);
    return true;
  }
  window.bailianOmni = { defaults, endpoint, understand, check };
})();
