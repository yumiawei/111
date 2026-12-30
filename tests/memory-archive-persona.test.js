const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('保存记忆库连带人设整包一起保存', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /function capturePersonaBundle\(chat\)/);
  assert.match(src, /personaBundle,/);
  // 分线要换的字段都在整包里
  for (const field of ['alternateGreetings', 'aiAvatarLibrary', 'myAvatarLibrary',
    'personaParagraphIds', 'identityLabel', 'characterNetwork', 'myRealName']) {
    assert.match(src, new RegExp(`${field}: (?:clone\\()?settings\\.${field}`), field);
  }
  assert.match(src, /members: chat\.isGroup \? clone\(chat\.members \|\| \[\]\) : null/);
  assert.match(src, /originalName: chat\.originalName/);
});

test('设置页还没点保存的人设编辑也带进存档', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /chat-settings-screen'\)\?\.classList\.contains\('active'\)/);
  assert.match(src, /const aiPersona = read\('ai-persona'\)/);
  assert.match(src, /bundle\.settings\.aiPersona = aiPersona/);
  assert.match(src, /const myPersona = read\('my-persona'\)/);
});

test('读档把人设整包换回，旧存档不整包也不清字段', () => {
  const src = read('modules/init-event-bindingsB.js');
  assert.match(src, /const personaBundle = archive\.data\.personaBundle;/);
  assert.match(src, /if \(personaBundle\.name\) chat\.name = personaBundle\.name;/);
  assert.match(src, /chat\.members = JSON\.parse\(JSON\.stringify\(personaBundle\.members\)\)/);
  assert.match(src, /const personaSettings = personaBundle\?\.settings \?\? savedSettings;/);
  assert.match(src, /syncCharacterNameInGroups/);
});
