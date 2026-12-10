const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../modules/feedback/mobile-verification.js'), 'utf8');

test('只向配对的 App 验证窗口返回安全验证码', () => {
  for (const origin of ['https://localhost', 'capacitor://localhost']) {
    const parent = {};
    const messages = [];
    const port = { postMessage(message) { messages.push(message); } };
    let onMessage, challenge;
    const window = {
      parent,
      addEventListener(type, handler) { onMessage = handler; },
      removeEventListener() { onMessage = null; },
      turnstile: { render(host, options) { challenge = options; } },
      EPHONE_FEEDBACK_CONFIG: { turnstileSiteKey: 'test' },
    };
    vm.runInNewContext(source, { window });
    const event = { source: parent, data: { type: 'ephone-mobile-feedback' }, ports: [port] };
    onMessage({ ...event, origin: 'https://unrelated.example' });
    onMessage({ ...event, origin: 'null' });
    onMessage({ ...event, origin, source: {} });
    assert.equal(challenge, undefined);

    onMessage({ ...event, origin });
    assert.equal(onMessage, null);
    challenge.callback('verified');
    challenge['expired-callback']();
    assert.deepEqual(messages.map(message => message.type), ['ready', 'token', 'expired']);
    assert.equal(messages[1].token, 'verified');
  }
});
