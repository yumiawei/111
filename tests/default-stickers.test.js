const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dep = name => require(process.env.STICKER_TEST_DEPS ? path.join(process.env.STICKER_TEST_DEPS, name) : name);
const Dexie = dep('dexie');
const { IDBFactory, IDBKeyRange } = dep('fake-indexeddb');
const source = fs.readFileSync(path.join(__dirname, '../modules/sticker-manager.js'), 'utf8');
const seedData = JSON.parse(fs.readFileSync(path.join(__dirname, '../default-stickers.json'), 'utf8'));

async function fixture(t) {
  const db = new Dexie('default-stickers-test', { indexedDB: new IDBFactory(), IDBKeyRange });
  db.version(1).stores({ userStickers: '&id, url, name, categoryId', stickerCategories: '++id, name' });
  await db.open();
  t.after(() => db.close());
  const sandbox = {
    console,
    window: { db },
    db,
    fetch: async url => {
      assert.equal(url, './default-stickers.json');
      return { ok: true, json: async () => JSON.parse(JSON.stringify(seedData)) };
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { db, seed: sandbox.window.seedDefaultStickersIfEmpty };
}

test('出厂数据结构：17 个分组，链接与名字齐全且名字不重复', () => {
  assert.equal(seedData.groups.length, 17);
  const names = [];
  let total = 0;
  for (const group of seedData.groups) {
    assert.ok(group.name && group.stickers.length > 0, group.name);
    for (const sticker of group.stickers) {
      total++;
      assert.ok(sticker.name, 'sticker name');
      assert.match(sticker.url, /^https?:\/\/\S+$/);
      assert.ok(!/\s/.test(sticker.url), sticker.url);
      names.push(sticker.name);
    }
  }
  assert.equal(total, 1404);
  assert.equal(new Set(names).size, names.length);
});

test('空库首次种入：分类与表情按组写入，重复调用不再种入', async t => {
  const { db, seed } = await fixture(t);
  assert.equal(await seed(), true);
  const categories = await db.stickerCategories.toArray();
  const stickers = await db.userStickers.toArray();
  assert.equal(categories.length, seedData.groups.length);
  assert.equal(stickers.length, 1404);
  const byCategory = new Map(categories.map(c => [c.id, c.name]));
  seedData.groups.forEach((group, index) => {
    const category = categories.find(c => c.name === group.name);
    assert.ok(category, group.name);
    const rows = stickers.filter(s => s.categoryId === category.id);
    assert.equal(rows.length, group.stickers.length, group.name);
    assert.deepEqual(
      rows.map(r => r.url).sort(),
      group.stickers.map(s => s.url).sort(),
      group.name
    );
    assert.ok(rows.every(r => byCategory.get(r.categoryId) === group.name));
    assert.ok(rows.every(r => r.id.startsWith(`builtin-sticker-${index + 1}-`)));
  });
  assert.equal(await seed(), false);
  assert.equal(await db.userStickers.count(), 1404);
  assert.equal(await db.stickerCategories.count(), seedData.groups.length);
});

test('已有表情或已有分类的浏览器不种入、不覆盖', async t => {
  {
    const { db, seed } = await fixture(t);
    await db.userStickers.add({ id: 'mine', name: '我的表情', url: 'https://example.com/a.png', categoryId: null });
    assert.equal(await seed(), false);
    assert.equal(await db.userStickers.count(), 1);
    assert.equal(await db.stickerCategories.count(), 0);
  }
  {
    const { db, seed } = await fixture(t);
    await db.stickerCategories.add({ name: '我的分类' });
    assert.equal(await seed(), false);
    assert.equal(await db.userStickers.count(), 0);
    assert.equal(await db.stickerCategories.count(), 1);
  }
});
