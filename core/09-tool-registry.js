/**
 * 工具列註冊表 — 把散落在列表頁的十幾顆按鈕，收成「系統健檢／查詢／維護／部署」四顆下拉
 *
 * 為什麼要這層：工具一支支長出來之後，685 的列表頁最多會同時出現 9 顆按鈕，
 * HR 得記住哪顆做什麼；而且每支各自寫一遍「建立按鈕 → 找 header → appendChild」，
 * App ID 守門有的有、有的沒有，貼錯 App 就冒出不該有的按鈕（2026-09-01 盤點時發現）。
 *
 * 這裡只做**容器**，不合併工具本體：每支工具照舊是自己的 IIFE，
 * 只把最後那段掛按鈕換成 `ToolRegistry.register({...})`。
 *
 * 【分組】docs/10-工具按鈕盤點與分組.md
 *   系統健檢 inspect  — 掃描 → 勾選 → 批次修正（互動一致、資料來源重疊）
 *   查詢 query    — 唯讀，輸入關鍵字看一條鏈
 *   維護 maintain — 主動性的大量寫入作業
 *   部署 deploy   — 把流程設定寫進申請 App（只在 736）
 *
 * 【影響的欄位】
 *   - 無（純 UI 容器）
 *
 * 【依賴】
 *   - core/04-utils.js（Utils.safeHandler）
 *   - SweetAlert2（工具執行失敗時報錯）
 *   - core/10-ui-theme.js（選單外觀：.ar-toolbar、.ar-menu-btn 等 class 與分組色調）
 *   ⚠️ 必須在所有 tools/*.js 之前載入（core 一律先載，自動滿足）
 *
 * 【變更履歷】
 *   2026-09-01  Jimmy/Claude  初版建立
 *   2026-12-03  Jimmy/Claude  UI 改版：外觀改用 core/10 的共用樣式（膠囊按鈕、白色選單），
 *                             分組顏色移到 core/10；選單項目可用鍵盤 Enter／空白鍵執行
 */
(() => {
  'use strict';

  const { safeHandler } = window.ApprovalRouting.Utils;

  const CONTAINER_ID = 'ar-toolbar';

  const GROUPS = Object.freeze([
    // 各組顏色在 core/10-ui-theme.js 的 GROUP_TONES，以 data-group 套用
    Object.freeze({ key: 'inspect',  label: '系統健檢', hint: '找出設定有問題的地方，並直接修正' }),
    Object.freeze({ key: 'query',    label: '查詢', hint: '只查看，不會改到任何資料' }),
    Object.freeze({ key: 'maintain', label: '維護', hint: '一次建立或修改大量設定' }),
    Object.freeze({ key: 'deploy',   label: '部署', hint: '把簽核流程設定寫進申請表單' }),
  ]);

  const GROUP_KEYS = new Set(GROUPS.map((g) => g.key));

  /** 已註冊的工具，依註冊順序（＝ JS 上傳順序，剛好就是檔名編號） */
  const tools = [];

  /**
   * 目前展開的選單。放在模組層而不是 mountInto 裡面，是因為「點別處收起來」的
   * document 監聽只掛一次——每次掛工具列都掛一組的話，列表頁換頁重畫就會愈疊愈多。
   */
  let openPanel = null;
  const closeOpenPanel = () => {
    if (!openPanel) return;
    openPanel.style.display = 'none';
    openPanel.previousElementSibling?.setAttribute('aria-expanded', 'false');
    openPanel = null;
  };
  document.addEventListener('click', closeOpenPanel);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOpenPanel(); });

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /**
   * 註冊一支工具
   *
   * @param {Object} tool
   * @param {string} tool.id      - 唯一代號（重複註冊會覆蓋，避免同一支 JS 被載入兩次長出兩顆）
   * @param {string} tool.group   - inspect / query / maintain / deploy
   * @param {string} tool.label   - 選單上的文字
   * @param {string} [tool.hint]  - 選單上的一行說明（HR 看得懂的白話）
   * @param {number[]} [tool.apps] - 可用的 App ID；省略＝不限（由上傳位置決定）
   * @param {Function} tool.run   - 點下去要跑的進入點（可為 async）
   */
  const register = (tool) => {
    if (!tool || !tool.id || !tool.label || typeof tool.run !== 'function') {
      console.error('[ApprovalRouting] 工具註冊失敗：缺少 id / label / run', tool);
      return;
    }
    if (!GROUP_KEYS.has(tool.group)) {
      console.error(`[ApprovalRouting] 工具「${tool.label}」的 group 不合法：${tool.group}`);
      return;
    }

    const entry = Object.freeze({ apps: [], hint: '', ...tool });
    const idx = tools.findIndex((t) => t.id === entry.id);
    if (idx >= 0) tools[idx] = entry;
    else tools.push(entry);
  };

  /** 這個 App 用得到的工具，依分組整理（沒有工具的分組不會出現） */
  const listFor = (appId) => {
    const id = Number(appId);
    const usable = tools.filter((t) => !t.apps.length || t.apps.includes(id));
    return GROUPS
      .map((g) => ({ ...g, tools: usable.filter((t) => t.group === g.key) }))
      .filter((g) => g.tools.length);
  };

  /** 執行一支工具：統一收斂錯誤處理，個別工具不必再各寫一次 try/catch */
  const runTool = async (tool) => {
    try {
      await tool.run();
    } catch (err) {
      console.error(`[ApprovalRouting] ${tool.label} 執行失敗`, err);
      // 工具中途可能開著 loading 視窗，先關掉才看得到錯誤
      if (window.Swal) {
        Swal.close();
        await Swal.fire({ icon: 'error', title: `${tool.label}失敗`, text: err?.message || String(err) });
      }
    }
  };

  /**
   * 把工具列畫進指定容器
   * @param {HTMLElement} container - kintone 的 header menu space
   * @param {number} appId
   * @returns {HTMLElement|null} 工具列元素；這個 App 沒有可用工具時回 null
   */
  const mountInto = (container, appId) => {
    if (!container) return null;
    document.getElementById(CONTAINER_ID)?.remove();

    const groups = listFor(appId);
    if (!groups.length) return null;

    const bar = document.createElement('div');
    bar.id = CONTAINER_ID;
    bar.className = 'ar-toolbar';

    const closeOpen = closeOpenPanel;

    for (const group of groups) {
      const wrap = document.createElement('div');
      wrap.className = 'ar-menu';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.group = group.key;
      btn.textContent = `${group.label} ▾`;
      btn.title = group.hint;
      btn.className = 'ar-menu-btn';
      btn.setAttribute('aria-haspopup', 'true');
      btn.setAttribute('aria-expanded', 'false');

      // 白底選單、淡色框線；滑過的那一項換成該組的淡底色＋左側色條（樣式在 core/10）。
      // 面板寬度依最長的那行自動撐開，字不換行——說明斷成兩截，年長使用者要多看一眼才會意。
      const panel = document.createElement('div');
      panel.className = 'ar-menu-panel';
      panel.dataset.group = group.key;
      panel.style.display = 'none';

      panel.innerHTML = group.tools.map((t, i) => `
        <div class="ar-menu-item" data-idx="${i}" role="button" tabindex="0">
          <div class="ar-menu-item__label">${esc(t.label)}</div>
          ${t.hint ? `<div class="ar-menu-item__hint">${esc(t.hint)}</div>` : ''}
        </div>`).join('');

      const runAt = (row) => {
        const idx = row?.dataset.idx;
        if (idx === undefined) return;
        closeOpen();
        runTool(group.tools[Number(idx)]);
      };
      panel.addEventListener('click', (e) => runAt(e.target.closest('[data-idx]')));
      panel.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        runAt(e.target.closest('[data-idx]'));
      });

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = panel.style.display === 'block';
        closeOpen();
        if (!isOpen) {
          panel.style.display = 'block';
          btn.setAttribute('aria-expanded', 'true');
          openPanel = panel;
        }
      });

      wrap.append(btn, panel);
      bar.appendChild(wrap);
    }

    container.appendChild(bar);
    return bar;
  };

  kintone.events.on(['app.record.index.show'], safeHandler(async (event) => {
    if (document.getElementById(CONTAINER_ID)) return event;

    const container = kintone.app.getHeaderMenuSpaceElement?.() ||
                      document.querySelector('.gaia-argoui-app-index-toolbar');
    mountInto(container, kintone.app.getId());
    return event;
  }));

  window.ApprovalRouting = window.ApprovalRouting || {};
  window.ApprovalRouting.ToolRegistry = Object.freeze({
    register, listFor, mountInto, runTool, GROUPS, CONTAINER_ID,
  });
})();
