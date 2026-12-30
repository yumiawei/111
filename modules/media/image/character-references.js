(() => {
  const rolesByMode = {user: ['user'], char: ['char'], both: ['user', 'char']};
  const labels = {user: 'USER', char: 'CHAR'};
  const chatPhotoProviders = {
    naiimag: 'novelai-enabled',
    googleimag: 'google-imagen-enabled',
    openaiimag: 'openai-image-enabled'
  };
  const photoSubjects = {user: '你的照片', char: '角色自己的照片', both: '你和角色的合照'};
  const geminiModel = 'gemini-3.1-flash-image';
  // 魔搭文生图模型（如 Z-Image-Turbo）不支持参考图，锁脸自动切到编辑模型；
  // 若用户在魔搭生图设置里填的本身就是编辑模型，则用她填的。
  function modelScopeEditModel() {
    const configured = localStorage.getItem('modelscope-image-model') || getModelScopeImageSettings().model || '';
    return /edit/i.test(configured) ? configured : 'Qwen/Qwen-Image-Edit-2511';
  }
  const googleOrigin = 'https://generativelanguage.googleapis.com';
  const byId = id => document.getElementById(id);

  function isPrivateCharacterChat(chat) {
    return chat && !chat.isGroup && !chat.isOnlineFriend && !chat.isGroupChat;
  }

  function isProviderEnabled(provider) {
    return Object.hasOwn(chatPhotoProviders, provider) &&
      localStorage.getItem(chatPhotoProviders[provider]) === 'true';
  }

  function chatPhotoProvider(requested = 'ai_image', chat) {
    // 角色可能沿用旧消息里的服务名。单聊不能调用已经关闭的生图服务。
    if (requested !== 'ai_image') {
      return isPrivateCharacterChat(chat) && !isProviderEnabled(requested) ? 'ai_image' : requested;
    }
    return Object.keys(chatPhotoProviders).find(isProviderEnabled) || 'ai_image';
  }

  function assistantPhotoPrompt(chat, {background = false} = {}) {
    if (!isPrivateCharacterChat(chat)) return '';
    const action = background ? '-   **发照片**: `{"type":"ai_image","description":"画面描述"}`' : '';
    if (chatPhotoProvider() === 'ai_image') return action;
    return action + '\n\n【照片里的人】当你决定在这个单聊发图时，如果画面只有你自己，在该图片对象里加 "photo_subject":"char"；如果画面只有正在和你聊天的用户，加 "photo_subject":"user"；如果画面只有你和正在和你聊天的用户两个人，加 "photo_subject":"both"。其他画面省略 photo_subject。根据照片里的实际人物填写，并保留原有的画面描述。';
  }

  function providerInfo(provider, mode) {
    if (!Object.hasOwn(rolesByMode, mode)) throw new Error('请选择画面人物。');
    if (provider === 'naiimag') {
      if (mode === 'both') throw new Error('NovelAI 只能参考一人的脸。合照请选择 GPT Image 或 Gemini 图像。');
      const settings = getNovelAISettings();
      const model = localStorage.getItem('novelai-model') || 'nai-diffusion-4-5-full';
      const connection = window.NovelAIConnection;
      const target = connection.resolve(settings);
      if (!localStorage.getItem('novelai-api-key')) throw new Error('请先填写 NovelAI 生图 Key。');
      if (!target.official || target.protocol !== 'native' || !/^nai-diffusion-4-5-(?:full|curated)$/i.test(model) ||
          connection.familyOf(model, settings.model_family) !== 'v45') {
        throw new Error('请在 NovelAI 生图设置中选择官方原生接口和 V4.5 Full 或 Curated。');
      }
      const recipient = new URL(connection.proxyUrl(target.url, settings)).origin;
      return {recipient, description: 'NovelAI 角色参考会额外消耗点数。'};
    }
    if (provider === 'openaiimag') {
      const settings = getOpenAIImageSettings();
      const model = localStorage.getItem('openai-image-model') || settings.model;
      if (!localStorage.getItem('openai-image-api-key')) throw new Error('请先填写 GPT 生图 Key。');
      if (!/^gpt-image-(?:2(?:[.-]|$)|1\.5(?:-|$))/i.test(model)) {
        throw new Error('请在 GPT 生图设置中选择支持图片编辑的 GPT Image 模型。');
      }
      const recipient = new URL(getOpenAIImageEditsUrl(settings.endpoint)).origin;
      return {recipient, description: '中转站需要支持 /v1/images/edits 和多图输入。'};
    }
    if (provider === 'googleimag') {
      if (!localStorage.getItem('google-imagen-api-key')) throw new Error('请先在 Google 生图设置中填写 Gemini API Key。');
      if (new URL(getGoogleImagenSettings().endpoint).origin !== googleOrigin) {
        throw new Error('Gemini 锁脸当前使用官方 Google 生图地址。');
      }
      return {recipient: googleOrigin, description: '使用 Gemini 3.1 Flash Image。'};
    }
    if (provider === 'modelscopeimag') {
      if (!localStorage.getItem('modelscope-image-api-key')) throw new Error('请先在魔搭生图设置中填写访问令牌。');
      const settings = getModelScopeImageSettings();
      const recipient = new URL(settings.endpoint || 'https://api-inference.modelscope.cn/v1').origin;
      return {recipient, description: `锁脸自动使用 ${modelScopeEditModel()}，参考图会发送到该地址；生成较慢，请耐心等。`};
    }
    throw new Error('请选择生图服务。');
  }

  async function withImage(blob, draw) {
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!image.naturalWidth || !image.naturalHeight) throw new Error('无法读取参考图。');
      return await draw(image);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function drawToCanvas(image, width, height, background) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
    const drawnWidth = image.naturalWidth * scale;
    const drawnHeight = image.naturalHeight * scale;
    ctx.drawImage(image, (width - drawnWidth) / 2, (height - drawnHeight) / 2, drawnWidth, drawnHeight);
    return canvas;
  }

  function normalizeImage(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024) {
      throw new Error('请选择 16 MB 以内的 JPG、PNG 或 WebP 图片。');
    }
    return withImage(file, image => {
      const scale = Math.min(1, 1440 / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = drawToCanvas(image, width, height, '#fff');
      return new Promise((resolve, reject) => canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('参考图处理失败。'));
      }, 'image/jpeg', 0.92));
    });
  }

  function prepareNovelReference(blob) {
    return withImage(blob, image => {
      const ratio = image.naturalWidth / image.naturalHeight;
      const [width, height] = ratio < 0.82 ? [1024, 1536] : ratio > 1.22 ? [1536, 1024] : [1472, 1472];
      return drawToCanvas(image, width, height, '#000').toDataURL('image/png').split(',')[1];
    });
  }

  // 场景没明确写全身/远景时，编辑模型总把人缩成远景全身、脸小得看不清。
  // 默认近景半身；只有场景明确要求全身、远景等才放开。
  function wantsWideFraming(prompt) {
    return /全身|远景|全景|长镜头|从头到脚|full[ -]?body|full[ -]?length|long shot|wide shot|head to toe/i.test(String(prompt || ''));
  }

  function imagePrompt(prompt, references) {
    const people = references.map(({role}, i) => `Reference image ${i + 1} shows ${labels[role]}.`).join(' ');
    const cast = references.length === 2
      ? 'Generate one image with both USER and CHAR as two distinct people. Keep each face matched to its own reference, without blending or swapping their features.'
      : `Generate one image of ${labels[references[0].role]}. Keep their facial identity recognizable.`;
    // 只锁脸不锁画风时，编辑模型（尤其魔搭 Qwen-Image-Edit）会自己加冷蓝紫、
    // 高对比的暗黑滤镜，和原图暖粉柔光完全两个样。明确要求保原图风格色调。
    const style = 'Preserve the reference image\'s original art style, color palette, lighting, skin tone and hair color. ' +
      'Keep a natural indoor or scenic background with the same soft atmosphere as the reference; ' +
      'never use a plain solid yellow background or empty studio backdrop unless the scene explicitly asks for one. ' +
      'Use soft, natural, gentle colors with even, flattering lighting. ' +
      'Avoid cold blue or purple color casts, harsh contrast, oversaturation, dark moody filters and horror-like tones, ' +
      'unless the scene explicitly asks for them.';
    // 只说保脸时编辑模型会把女生生成男生、金发。锁性别、脸和发色，
    // 发型、服装可以按场景变，不锁；场景明确染发才改发色。
    const identity = 'This is the exact same person as in the reference image: keep the same gender, age, face and hair color. ' +
      'A woman in the reference must stay a woman, and a man must stay a man — never change their gender, ' +
      'never swap in a different person, and never turn dark hair blonde or golden. ' +
      'Hairstyle and clothing may change freely as the scene describes, but keep the original hair color ' +
      'unless the scene explicitly asks to dye the hair.';
    const framing = wantsWideFraming(prompt)
      ? 'Use the wide or full-body framing the scene explicitly asks for.'
      : 'Default framing: a close medium close-up, half-body shot cropped from about the waist up, camera close to the subject. ' +
        'The subject fills most of the frame and the face is large and clearly visible. ' +
        'Do not show the legs or feet. Do not use a full-body shot, long shot or distant wide shot, ' +
        'and do not make the person small in the frame, ' +
        'unless the scene explicitly asks for full body or a wide shot.';
    const styleWords = '光影：soft layered lighting, brighten skin & hair texture, realistic light and shadow,画风质感：一种韩系半写实厚涂+二次元美型的男性/女性角色插画风格，笔触细腻，细节丰富，光影柔和，色彩偏冷调，自然融合油画/板绘质感，人物皮肤白皙通透但不夸张，比例偏美型，头身比、五官比例更精致，整体呈现出精致、魅惑、略带慵懒的氛围感，需严格规避真实人像质感，整体风格偏二次元插画！';
    return `${people} ${cast} ${identity} ${style} ${framing} ${styleWords} Follow this scene for the expression and pose: ${prompt}`;
  }

  async function generateGeminiImage(prompt, references, apiTrace) {
    const settings = getGoogleImagenSettings();
    const key = getRandomValue(localStorage.getItem('google-imagen-api-key'));
    const parts = [{text: [prompt, settings.positivePrompt].filter(Boolean).join('\n')}];
    for (const {role, image} of references) {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('无法读取参考图。'));
        reader.readAsDataURL(image);
      });
      parts.push({text: `${labels[role]} identity reference`}, {inlineData: {mimeType: image.type, data}});
    }
    const response = await fetch(`${googleOrigin}/v1beta/models/${geminiModel}:generateContent`, {
      apiTrace,
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': key},
      body: JSON.stringify({
        contents: [{parts}],
        generationConfig: {
          responseModalities: ['IMAGE'],
          imageConfig: {aspectRatio: settings.aspectRatio || '1:1'}
        }
      }),
      signal: AbortSignal.timeout(180000),
      credentials: 'omit',
      redirect: 'error'
    });
    if (!response.ok) throw new Error(`Gemini 生图请求失败（HTTP ${response.status}）。`);
    const data = await response.json();
    const images = data.candidates?.flatMap(candidate => candidate.content?.parts || []) || [];
    const image = images.find(part => !part.thought && part.inlineData?.data)?.inlineData;
    if (!image || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)) {
      throw new Error('Gemini 没有返回可用图片。');
    }
    return {imageUrl: `data:${image.mimeType};base64,${image.data}`, fullPrompt: prompt, model: geminiModel, mimeType: image.mimeType};
  }

  async function readReferences(chatId, mode) {
    return Promise.all(rolesByMode[mode].map(async role => {
      const row = await db.imageReferences.get([chatId, role]);
      return {role, image: row?.image};
    }));
  }

  async function generateWithReferences(chatId, provider, mode, prompt, recipient, references, apiTrace) {
    apiTrace ||= globalThis.ApiCallInspector?.step(null, '使用角色参考图生成图片', {
      path: '生图 → 角色参考图', chat: window.state?.chats?.[chatId], target: { id: chatId, type: '参考图所属会话' }
    });
    let result;
    if (provider === 'naiimag') {
      const reference = await prepareNovelReference(references[0].image);
      if (providerInfo(provider, mode).recipient !== recipient) throw new Error('生图地址已更换，请重新生成。');
      result = await generateNaiImageFromPrompt(prompt, mode === 'char' ? chatId : undefined, reference, apiTrace);
    } else {
      const fullPrompt = imagePrompt(prompt, references);
      if (providerInfo(provider, mode).recipient !== recipient) throw new Error('生图地址已更换，请重新生成。');
      if (provider === 'modelscopeimag') {
        const imageUrls = await Promise.all(references.map(({image}) => new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('无法读取参考图。'));
          reader.readAsDataURL(image);
        })));
        result = await generateModelScopeImageFromPrompt(fullPrompt, null, {
          imageUrls,
          model: modelScopeEditModel(),
          closeFraming: !wantsWideFraming(prompt),
          apiTrace
        });
      } else {
        result = provider === 'openaiimag'
          ? await generateOpenAIImageFromPrompt(fullPrompt, references, apiTrace)
          : await generateGeminiImage(fullPrompt, references, apiTrace);
      }
    }
    return {...result, imageReference: {mode, recipient}};
  }

  async function generate(chatId, provider, mode, prompt, expectedRecipient, apiTrace) {
    const {recipient} = providerInfo(provider, mode);
    if (expectedRecipient && expectedRecipient !== recipient) {
      throw new Error('生图服务的地址已更换。请从锁脸生图面板重新选择服务。');
    }
    const references = await readReferences(chatId, mode);
    const missing = references.find(({image}) => !(image instanceof Blob));
    if (missing) throw new Error(`请添加 ${labels[missing.role]} 参考图。`);
    return generateWithReferences(chatId, provider, mode, prompt, recipient, references, apiTrace);
  }

  async function generateAssistantPhoto(chat, mode, provider, prompt, apiTrace) {
    if (!isPrivateCharacterChat(chat) || typeof mode !== 'string' || !Object.hasOwn(photoSubjects, mode)) return;
    if (!isProviderEnabled(provider)) return;
    try {
      const references = await readReferences(chat.id, mode);
      if (!isProviderEnabled(provider)) return;
      const missing = references.filter(({image}) => !(image instanceof Blob));
      if (missing.length) {
        return {failure: {mode, reason: 'missing', missingRole: missing.length === 1 ? missing[0].role : 'both'}};
      }
      let recipient;
      try {
        ({recipient} = providerInfo(provider, mode));
      } catch {
        return {failure: {mode, reason: 'unsupported'}};
      }
      const result = await generateWithReferences(chat.id, provider, mode, prompt, recipient, references, apiTrace);
      return {image: {...result, type: provider, prompt}};
    } catch {
      return {failure: {mode, reason: 'failed'}};
    }
  }

  const noticeDialog = byId('assistant-photo-notice');
  const failureDescriptions = {
    missing: role => role === 'both' ? '还没上传你和角色的参考图' :
      (role === 'char' ? '还没上传角色的参考图' : '还没上传你的参考图'),
    unsupported: () => '当前生图服务或配置不支持锁脸',
    failed: () => '生图服务未能生成可用的锁脸图片'
  };
  let displayedNotice;

  function showAssistantPhotoNotice(chatId) {
    if (!noticeDialog || displayedNotice || document.hidden || state.activeChatId !== chatId ||
        !byId('chat-interface-screen')?.classList.contains('active')) return;
    const chat = state.chats[chatId];
    if (!isPrivateCharacterChat(chat) || chatPhotoProvider() === 'ai_image') return;
    const messages = chat.history.filter(message => {
      const failure = message.imageReferenceFailure;
      return message.role === 'assistant' && failure && typeof failure.mode === 'string' &&
        typeof failure.reason === 'string' && Object.hasOwn(photoSubjects, failure.mode) &&
        Object.hasOwn(failureDescriptions, failure.reason);
    });
    if (!messages.length) return;
    const reasons = messages.map(({imageReferenceFailure: {mode, reason, missingRole}}) =>
      `${photoSubjects[mode]}：${failureDescriptions[reason](missingRole || mode)}。`);
    byId('assistant-photo-notice-reasons').textContent = [...new Set(reasons)].join('\n');
    noticeDialog.showModal();
    displayedNotice = {chatId, messages};
  }

  noticeDialog?.addEventListener('close', async () => {
    if (!displayedNotice) return;
    const {chatId, messages} = displayedNotice;
    const acknowledged = new Map(messages.map(message => [message.timestamp, message.imageReferenceFailure]));
    for (const message of messages) delete message.imageReferenceFailure;
    try {
      await db.chats.where('id').equals(chatId).modify(chat => {
        for (const message of chat.history) {
          const failure = acknowledged.get(message.timestamp);
          if (failure && message.imageReferenceFailure?.mode === failure.mode &&
              message.imageReferenceFailure?.reason === failure.reason) {
            delete message.imageReferenceFailure;
          }
        }
      });
    } catch (error) {
      for (const message of messages) message.imageReferenceFailure = acknowledged.get(message.timestamp);
      console.error('保存锁脸提示状态失败:', error);
      return;
    } finally {
      displayedNotice = undefined;
    }
    showAssistantPhotoNotice(state.activeChatId);
  });

  window.CharacterImageReferences = {generate, chatPhotoProvider, assistantPhotoPrompt, generateAssistantPhoto, showAssistantPhotoNotice};

  const dialog = byId('image-reference-dialog');
  const openButton = byId('open-image-reference-btn');
  if (!dialog || !openButton) return;
  const form = byId('image-reference-form');
  const modeInput = byId('image-reference-mode');
  const providerInput = byId('image-reference-provider');
  const promptInput = byId('image-reference-prompt');
  const resultImage = byId('image-reference-result');
  const status = byId('image-reference-status');
  const send = byId('image-reference-send');
  const backgroundButton = byId('image-reference-background');
  const slots = [...dialog.querySelectorAll('[data-reference-role]')];
  let chatId;
  let result;
  let busy = false;
  // 后台生图任务：关掉/缩小弹窗不中断，好了弹通知 + 悬浮小条点回来看。
  let job = null;

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.id = 'image-reference-pill';
  pill.hidden = true;
  document.body.appendChild(pill);

  // 小条可拖动（默认在底部会挡输入栏）：拖到哪记哪，下次还在那；轻点还是打开面板。
  const PILL_POS_KEY = 'image-reference-pill-pos';
  let pillDrag = null;
  let pillSuppressClick = false;
  function clampPill(left, top) {
    const maxLeft = Math.max(0, window.innerWidth - pill.offsetWidth);
    const maxTop = Math.max(0, window.innerHeight - pill.offsetHeight);
    return [Math.min(Math.max(0, left), maxLeft), Math.min(Math.max(0, top), maxTop)];
  }
  function placePill(left, top) {
    const [x, y] = clampPill(left, top);
    pill.style.left = `${x}px`;
    pill.style.top = `${y}px`;
    pill.style.bottom = 'auto';
    pill.style.transform = 'none';
  }
  function applySavedPillPos() {
    try {
      const pos = JSON.parse(localStorage.getItem(PILL_POS_KEY) || 'null');
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
      // 存的是占可移动范围的比例，换屏幕尺寸/横竖屏也不会跑出画面。
      placePill(pos.x * Math.max(0, window.innerWidth - pill.offsetWidth),
        pos.y * Math.max(0, window.innerHeight - pill.offsetHeight));
    } catch { /* 位置读坏了就用默认位置 */ }
  }
  pill.addEventListener('pointerdown', event => {
    const rect = pill.getBoundingClientRect();
    pillDrag = {id: event.pointerId, startX: event.clientX, startY: event.clientY,
      left: rect.left, top: rect.top, moved: false};
    pill.setPointerCapture?.(event.pointerId);
  });
  pill.addEventListener('pointermove', event => {
    if (!pillDrag || event.pointerId !== pillDrag.id) return;
    const dx = event.clientX - pillDrag.startX;
    const dy = event.clientY - pillDrag.startY;
    if (!pillDrag.moved && Math.hypot(dx, dy) < 6) return;
    pillDrag.moved = true;
    pill.classList.add('dragging');
    placePill(pillDrag.left + dx, pillDrag.top + dy);
    event.preventDefault();
  });
  const endPillDrag = event => {
    if (!pillDrag || event.pointerId !== pillDrag.id) return;
    if (pillDrag.moved) {
      pillSuppressClick = true;
      const rect = pill.getBoundingClientRect();
      const rangeX = Math.max(1, window.innerWidth - pill.offsetWidth);
      const rangeY = Math.max(1, window.innerHeight - pill.offsetHeight);
      try {
        localStorage.setItem(PILL_POS_KEY, JSON.stringify({x: rect.left / rangeX, y: rect.top / rangeY}));
      } catch { /* 存不下也不影响这次拖动 */ }
    }
    pillDrag = null;
    pill.classList.remove('dragging');
  };
  pill.addEventListener('pointerup', endPillDrag);
  pill.addEventListener('pointercancel', endPillDrag);
  window.addEventListener('resize', () => { if (!pill.hidden) applySavedPillPos(); });

  function clearResult() {
    result = null;
    resultImage.hidden = true;
    resultImage.removeAttribute('src');
    send.hidden = true;
  }

  function refreshPill() {
    if (!job || dialog.open) {
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    pill.textContent = job.status === 'running' ? '🎀 锁脸生图生成中…点我查看'
      : job.status === 'done' ? '🎀 锁脸图生好啦，点我看'
      : '🎀 锁脸生图没生出来，点我看';
    applySavedPillPos();
  }

  function setGenerating(on) {
    backgroundButton.hidden = !on;
    for (const control of form.elements) {
      // 生成中也能关弹窗/切后台，其余控件锁住防重复提交和中途改参考图。
      control.disabled = on && control.id !== 'image-reference-close' &&
        control.id !== 'image-reference-background';
    }
  }

  function restoreJob() {
    if (!job || job.chatId !== chatId) return false;
    if (job.status === 'running') {
      clearResult();
      status.textContent = '正在生成图片…可以点「后台生」关掉弹窗去玩，好了会通知你。';
      setGenerating(true);
    } else if (job.status === 'done') {
      result = job.result;
      resultImage.src = result.imageUrl;
      resultImage.hidden = false;
      send.hidden = false;
      status.textContent = '图片已生成。';
      setGenerating(false);
    } else {
      clearResult();
      status.textContent = job.error || '生成失败，请重试。';
      setGenerating(false);
    }
    return true;
  }

  function refreshOptions() {
    const novelOption = byId('image-reference-novel-option');
    novelOption.disabled = modeInput.value === 'both';
    if (providerInput.selectedOptions[0]?.disabled) providerInput.value = 'openaiimag';
    try {
      const info = providerInfo(providerInput.value, modeInput.value);
      status.textContent = `${info.recipient} · ${info.description}`;
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function refreshSlot(slot) {
    const role = slot.dataset.referenceRole;
    const row = await db.imageReferences.get([chatId, role]);
    const img = slot.querySelector('img');
    if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
    if (row?.image) img.src = URL.createObjectURL(row.image);
    else img.removeAttribute('src');
    img.hidden = !row?.image;
    slot.querySelector('[data-remove-reference]').hidden = !row?.image;
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    const controls = [...form.elements];
    controls.forEach(control => { control.disabled = true; });
    try {
      await action();
    } catch (error) {
      status.textContent = error.message || '操作失败，请重试。';
    } finally {
      controls.forEach(control => { control.disabled = false; });
      busy = false;
      if (job?.status === 'running' && job.chatId === chatId) setGenerating(true);
    }
  }

  openButton.addEventListener('click', () => {
    const chat = state.chats[state.activeChatId];
    if (!chat || dialog.open) return;
    if (!isPrivateCharacterChat(chat)) {
      showCustomAlert('锁脸生图', '请在与 CHAR 的单聊中使用锁脸生图。');
      return;
    }
    if (chatId !== chat.id) {
      form.reset();
      chatId = chat.id;
    }
    if (!restoreJob()) clearResult();
    refreshOptions();
    if (job?.chatId === chatId) restoreJob();
    dialog.showModal();
    refreshPill();
    run(() => Promise.all(slots.map(refreshSlot)));
  });

  byId('image-reference-close').addEventListener('click', () => dialog.close());
  backgroundButton.addEventListener('click', () => dialog.close());
  pill.addEventListener('click', () => {
    // 刚拖完松手的那一下不算点击，免得拖完就把面板打开。
    if (pillSuppressClick) { pillSuppressClick = false; return; }
    if (!job) return;
    if (state.chats[job.chatId]) chatId = job.chatId;
    restoreJob();
    if (!dialog.open) dialog.showModal();
    refreshPill();
    run(() => Promise.all(slots.map(refreshSlot)));
  });
  // 生成中按返回/ESC 也只是缩小到后台，不取消任务。
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  resultImage.addEventListener('load', () => {
    if (dialog.open && !resultImage.hidden) resultImage.scrollIntoView({block: 'nearest'});
  });
  dialog.addEventListener('close', () => {
    // 有后台任务（生成中/已生好待发）时保留结果，关弹窗只是缩小。
    if (!job || job.chatId !== chatId) clearResult();
    refreshPill();
    for (const slot of slots) {
      const img = slot.querySelector('img');
      if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      img.removeAttribute('src');
      img.hidden = true;
      slot.querySelector('[data-remove-reference]').hidden = true;
    }
  });
  for (const input of [modeInput, providerInput]) input.addEventListener('change', refreshOptions);

  for (const slot of slots) {
    const role = slot.dataset.referenceRole;
    const input = slot.querySelector('input');
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      run(async () => {
        const image = await normalizeImage(file);
        await db.imageReferences.put({chatId, role, image});
        await refreshSlot(slot);
        refreshOptions();
      });
    });
    slot.querySelector('[data-remove-reference]').addEventListener('click', () => run(async () => {
      await db.imageReferences.delete([chatId, role]);
      await refreshSlot(slot);
      refreshOptions();
    }));
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    if (job?.status === 'running') {
      status.textContent = '已经有一张在后台生成啦，等它好了再生成下一张。';
      return;
    }
    const prompt = promptInput.value.trim();
    if (!prompt) {
      status.textContent = '请填写画面描述。';
      return;
    }
    const type = providerInput.value;
    const mode = modeInput.value;
    let recipient;
    try {
      ({recipient} = providerInfo(type, mode));
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    const jobChatId = chatId;
    job = {chatId: jobChatId, status: 'running'};
    clearResult();
    status.textContent = '正在生成图片…可以点「后台生」关掉弹窗去玩，好了会通知你。';
    setGenerating(true);
    // 不 await 在弹窗流程里：关弹窗后任务继续跑，好了通知。
    generate(jobChatId, type, mode, prompt, recipient).then(image => {
      job = {chatId: jobChatId, status: 'done', result: {...image, type, prompt}};
      if (dialog.open && chatId === jobChatId) restoreJob();
      else {
        refreshPill();
        showToast('锁脸图生好啦，点小条看', 'success', 5000);
      }
    }).catch(error => {
      job = {chatId: jobChatId, status: 'error', error: error.message || '生成失败，请重试。'};
      if (dialog.open && chatId === jobChatId) restoreJob();
      else {
        refreshPill();
        showToast('锁脸生图没生出来，点小条看', 'error', 5000);
      }
    });
  });

  send.addEventListener('click', () => run(async () => {
    const chat = state.chats[chatId];
    if (!result || !chat || state.activeChatId !== chatId) throw new Error('请回到生成这张图片的聊天。');
    const lastTimestamp = chat.history.at(-1)?.timestamp;
    const message = {...result, role: 'user', timestamp: Math.max(Date.now(), (Number(lastTimestamp) || 0) + 1)};
    if (!await db.chats.update(chatId, {history: [...chat.history, message]})) {
      throw new Error('聊天已删除，无法发送图片。');
    }
    chat.history.push(message);
    job = null;
    clearResult();
    dialog.close();
    refreshPill();
    await appendMessage(message, chat);
    renderChatList();
  }));
})();
