// 人味注入层测试（0.8.3）
// 只测「拼出来的提示词对不对」和「配置读不读得回」，不碰真实本子。
//   node tests/tone.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-tone-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'));
process.chdir(tmp);

const toneMod = await import(new URL('../lib/tone.mjs', import.meta.url).href);
const storeMod = await import(new URL('../lib/store.mjs', import.meta.url).href);
const { buildTonePrompt, normalizeToneLevel, DEFAULT_TONE_LEVEL, TONE_LEVELS } = toneMod;
const { readConfig, DEFAULT_CONFIG } = storeMod;

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

// ── 档位归一 ──
check('默认档是 light', DEFAULT_TONE_LEVEL === 'light');
check('三档齐全', TONE_LEVELS.join(',') === 'off,light,normal');
check('大写能认', normalizeToneLevel('LIGHT') === 'light');
check('带空格能认', normalizeToneLevel('  normal ') === 'normal');
check('认不出回默认', normalizeToneLevel('max') === 'light');
check('空值回默认', normalizeToneLevel() === 'light');

// ── 三档输出 ──
const off = buildTonePrompt('off');
const light = buildTonePrompt('light');
const normal = buildTonePrompt('normal');

check('off 档是空串', off === '');
check('light 档有内容', light.length > 100, `${light.length} 字`);
check('normal 档比 light 长', normal.length > light.length);
check('light 有尾巴词表', light.includes('啊 / 啦 / 嘛 / 吧 / 的 / 呢 / 哦'));
check('light 有犹豫', light.includes('呃 / 嗯 / 那个'));
check('light 有微标记', light.includes('我也试过') && light.includes('好像挺麻烦'));
check('light 有结构腔扎堆那条', light.includes('三种扎堆才是机器味'));
check('light 有「干活一个字都不加」', light.includes('干活时一个字都不加'));
check('light 点名代码和路径', light.includes('写代码') && light.includes('报路径'));
check('light 不含废话额度', !light.includes('说到这个'));
check('normal 才给废话额度', normal.includes('说到这个'));
check('light 不超 700 字（每轮省 token）', light.length < 700, `${light.length} 字`);

// ── 接进配置 ──
check('默认配置 injectTone 为真', DEFAULT_CONFIG.injectTone === true);
check('默认配置 toneLevel 是 light', DEFAULT_CONFIG.toneLevel === 'light');
check('空白配置读出来是 light', buildTonePrompt(readConfig().toneLevel) === light);

// 写一份合法配置（fs.writeFileSync 默认不带 BOM）
fs.writeFileSync(
  path.join(tmp, '.dsh-book', 'config.json'),
  JSON.stringify({ injectTone: true, toneLevel: 'off' }),
  'utf8',
);
const c = readConfig();
check('配置读得回 off', c.toneLevel === 'off');
check('off 档整节为空（宿主跳过）', buildTonePrompt(c.toneLevel) === '');

// 坏的配置不炸，回默认
fs.writeFileSync(path.join(tmp, '.dsh-book', 'config.json'), '{坏了', 'utf8');
check('配置坏了回默认 light', readConfig().toneLevel === 'light');

const failed = results.filter((r) => !r.ok);
console.log(`\n结果: ${failed.length ? 'FAIL ' + failed.length : 'PASS'}（${results.length} 项）`);
process.exit(failed.length ? 1 : 0);
