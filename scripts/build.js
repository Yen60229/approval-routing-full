/**
 * 把 685、686、736 各自要上傳的 JS 依上傳順序合併成一支檔案，輸出到 dist/
 *
 * 【影響的欄位】
 *   - 無（只產生檔案，不碰 kintone）
 *
 * 【依賴】
 *   - 上傳順序以 docs/10-工具按鈕盤點與分組.md 第四節為準，改了那張表這裡也要跟著改
 *   - 每支原始檔都是 IIFE，靠 window 全域溝通，所以直接照順序串接即可，不需要打包器
 *
 * 【變更履歷】
 *   2026-12-03  Jimmy  新增：npm run build 產生 dist/app-685.js、app-686.js、app-736.js
 *   2026-12-03  Jimmy  可帶 App ID 參數只打包指定的 App（npm run build -- 685）
 *   2026-12-03  Jimmy  685／686／736 加上 core/10-ui-theme.js（共用畫面樣式）
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CONFIG = Object.freeze({
  OUT_DIR: 'dist',
  // 順序照 docs/10 第四節，不要任意調換
  APPS: Object.freeze({
    685: Object.freeze({
      name: '角色定義表',
      files: [
        'coding_tools.js',
        'core/01-config.js',
        'core/05-vendor.js',
        'core/04-utils.js',
        'core/02-api-client.js',
        'core/03-chain-builder.js',
        'core/06-route-engine.js',
        'core/07-role-picker.js',
        'core/08-directory.js',
        'core/09-tool-registry.js',
        'core/10-ui-theme.js',
        'apps/role-definition/01-role-form-init.js',
        'apps/role-definition/02-field-display.js',
        'apps/role-definition/03-next-role-dropdown.js',
        'apps/role-definition/04-chain-preview.js',
        'apps/role-definition/05-detail-card.js',
        'apps/role-definition/06-edit-layout.js',
        'apps/role-definition/07-role-name-selector.js',
        'tools/01-health-check.js',
        'tools/02-simulator.js',
        'tools/04-batch-role-creator.js',
        'tools/05-coverage-check.js',
        'tools/06-holder-duplicate-check.js',
        'tools/07-batch-next-role.js',
        'tools/08-role-chain-search.js',
        'tools/09-role-id-format-check.js',
        'tools/11-org-sync-check.js',
      ],
    }),
    686: Object.freeze({
      name: '員工起點對照表',
      files: [
        'coding_tools.js',
        'core/01-config.js',
        'core/05-vendor.js',
        'core/04-utils.js',
        'core/02-api-client.js',
        'core/03-chain-builder.js',
        'core/07-role-picker.js',
        'core/08-directory.js',
        'core/09-tool-registry.js',
        'core/10-ui-theme.js',
        'apps/employee-entry/01-entry-form-init.js',
        'apps/employee-entry/02-batch-import.js',
        'tools/02-simulator.js',
        'tools/03-reverse-query.js',
        'tools/05-coverage-check.js',
        'tools/09-role-id-format-check.js',
        'tools/11-org-sync-check.js',
      ],
    }),
    736: Object.freeze({
      name: '表單路由設定表',
      files: [
        'coding_tools.js',
        'core/01-config.js',
        'core/05-vendor.js',
        'core/04-utils.js',
        'core/02-api-client.js',
        'core/03-chain-builder.js',
        'core/06-route-engine.js',
        'core/07-role-picker.js',
        'core/09-tool-registry.js',
        'core/10-ui-theme.js',
        'apps/form-route/01-route-form.js',
        'tools/10-status-generator.js',
      ],
    }),
  }),
});

// 讀檔並去掉 BOM；遇到 NUL 字元直接中止（曾經發生過，上傳後會壞）
const readSource = async (rel) => {
  const text = (await readFile(path.join(ROOT, rel), 'utf8')).replace(/^﻿/, '');
  if (text.includes('\0')) throw new Error(`${rel} 含有 NUL 字元，請先清掉`);
  return text;
};

const buildApp = async (appId, { name, files }) => {
  const sources = await Promise.all(files.map(readSource));
  const header = [
    '/**',
    ` * ${name}（${appId}）合併檔：由 npm run build 自動產生，請勿直接修改`,
    ` * 產生時間：${new Date().toISOString()}`,
    ' * 內含（依載入順序）：',
    ...files.map((f, i) => ` *   ${String(i + 1).padStart(2, '0')}. ${f}`),
    ' */',
  ].join('\n');

  // 每段前面加 ; 避免上一支檔案結尾沒分號造成 ASI 問題
  const body = sources
    .map((src, i) => `\n// ===== ${files[i]} =====\n;${src.trimEnd()}\n`)
    .join('');
  const output = `${header}\n${body}`;

  // 語法檢查：只編譯不執行
  new vm.Script(output, { filename: `app-${appId}.js` });

  const outFile = path.join(ROOT, CONFIG.OUT_DIR, `app-${appId}.js`);
  await writeFile(outFile, output, 'utf8');
  return { appId, name, count: files.length, kb: (Buffer.byteLength(output) / 1024).toFixed(1) };
};

// 指令列參數：沒給就全打包；給了 App ID（可多個）就只打包那幾個
const pickTargets = (args) => {
  if (args.length === 0) return Object.keys(CONFIG.APPS);
  const unknown = args.filter((id) => !Object.hasOwn(CONFIG.APPS, id));
  if (unknown.length) {
    throw new Error(`不認得的 App ID：${unknown.join('、')}（可用：${Object.keys(CONFIG.APPS).join('、')}）`);
  }
  return [...new Set(args)];
};

const main = async () => {
  const targets = pickTargets(process.argv.slice(2));
  await mkdir(path.join(ROOT, CONFIG.OUT_DIR), { recursive: true });
  const results = await Promise.all(targets.map((id) => buildApp(id, CONFIG.APPS[id])));
  results.forEach(({ appId, name, count, kb }) =>
    console.log(`✔ ${CONFIG.OUT_DIR}/app-${appId}.js  ${name}  ${count} 支檔案  ${kb} KB`));
};

main().catch((err) => {
  console.error(`✘ 打包失敗：${err.message}`);
  process.exit(1);
});
