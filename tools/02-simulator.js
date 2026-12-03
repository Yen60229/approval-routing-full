/**
 * 測試模擬器 — 任選員工模擬簽核鏈（不寫入資料）
 *
 * 在角色定義表或員工起點對照表列表頁的「查詢」選單提供「模擬器」，
 * HR / IT 輸入姓名或帳號的部分字元即可從清單點選，立即預覽該員工送單後的完整簽核鏈。
 *
 * 【依賴】
 *   - core/01-config.js（Config）
 *   - core/02-api-client.js（ApiClient）
 *   - core/03-chain-builder.js（Engine.simulateChain）
 *   - core/04-utils.js（Utils）
 *   - core/07-role-picker.js（RolePicker：可搜尋下拉，這裡拿來搜人不是搜角色，
 *     純 DOM 元件不認欄位，見 core/07 檔頭說明）
 *   - core/08-directory.js（Directory.fetchAllUsers：全公司使用者清單）
 *   - core/10-ui-theme.js（.ar-tl、.ar-intro 等共用樣式）
 *
 * 【變更履歷】
 *   2026-04-18  Jimmy/Claude  初版建立
 *   2026-09-01  Jimmy/Claude  輸入框改成可搜尋下拉：打姓名或帳號的部分字元就能從清單點選，
 *                              不必自己記住並打對完整的登入帳號
 *   2026-12-03  Jimmy/Claude  UI 改版：選人視窗加寬到 720px，並替搜尋清單留出高度，
 *                              清單不再被視窗擠成一小條要捲動；結果改用共用的步驟樣式
 */
(() => {
  'use strict';

  const { APP_ID, ROLE_FIELDS: RF, CHAIN_FIELDS: CF } = window.ApprovalRouting.Config;
  const { simulateChain } = window.ApprovalRouting.Engine;
  const { safeHandler, clearRoleCache } = {
    ...window.ApprovalRouting.Utils,
    clearRoleCache: window.ApprovalRouting.ApiClient.clearRoleCache,
  };
  const { create: createPicker } = window.ApprovalRouting.RolePicker;
  const { fetchAllUsers } = window.ApprovalRouting.Directory;

  const CONFIG = Object.freeze({
    PICK_WIDTH:        720,   // 選人視窗寬度
    LIST_MAX_HEIGHT:   320,   // 搜尋清單最多多高（px）
    // 清單是浮在輸入框下方的，視窗內容區要先留出這麼高，清單才不會被視窗裁掉、擠成一小條
    PICK_SLOT_HEIGHT:  390,
    RESULT_WIDTH:      680,
  });

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');


  // -------------------------------------------------------------------
  // 模擬結果渲染
  // -------------------------------------------------------------------

  const renderChainResult = (chain) => {
    if (chain.length === 0) return '<div class="ar-empty">這個人沒有任何簽核關卡</div>';

    const items = chain.map((step) => {
      // 子表格列格式 { value: { 欄位代碼: { type, value } } }（2026-09-01 assembleChainStep 改版，
      // 見 core/03-chain-builder.js）；adapter 一直是照這個格式讀的，這裡原本沒跟著改
      const row      = step.value;
      const stepNo   = row[CF.STEP_NO].value;
      const roleName = row[CF.STEP_NAME].value;
      const roleId   = row[CF.ROLE_ID].value;
      const signers  = row[CF.EXPECTED_SIGNERS].value.map((u) => esc(u.code)).join('、');
      const isEnd    = Number(stepNo) === chain.length;

      return `
        <li class="ar-tl__item${isEnd ? ' ar-tl__item--end' : ''}">
          <div class="ar-tl__no">${esc(stepNo)}</div>
          <div class="ar-tl__body">
            <div class="ar-tl__name">${esc(roleName)}
              ${isEnd ? '<span class="ar-tag ar-tag--success" style="margin-left:6px;">終點</span>' : ''}</div>
            <div class="ar-tl__sub">簽核者：${signers || '<span class="ar-text-danger">沒有指定簽核者</span>'}</div>
            <div class="ar-tl__sub">角色代碼 <span class="ar-code">${esc(roleId)}</span></div>
          </div>
        </li>`;
    }).join('');

    return `<ol class="ar-tl">${items}</ol>`;
  };

  // -------------------------------------------------------------------
  // 模擬器主流程
  // -------------------------------------------------------------------

  const runSimulator = async () => {
    // Step 0：先把全公司使用者清單抓回來，才有得搜尋
    Swal.fire({ title: '讀取人員名單...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    const { actives } = await fetchAllUsers();
    Swal.close();

    // Step 1：搜姓名或帳號、點選一個人
    // 顯示名稱把姓名跟帳號併在同一個字串裡，RolePicker 只認 name 這個欄位做子字串比對，
    // 這樣打「山田」或打「yamada」都篩得到，不必額外改共用元件的搜尋邏輯。
    let picked = null;
    const { isConfirmed } = await Swal.fire({
      title: '簽核流程模擬器',
      html: `
        <p class="ar-intro">輸入姓名或帳號的部分字，選一個人看看他送出申請後會經過哪些關卡。</p>
        <div id="ar-sim-picker-slot" style="min-height:${CONFIG.PICK_SLOT_HEIGHT}px;"></div>
      `,
      width: CONFIG.PICK_WIDTH,
      showCancelButton: true,
      confirmButtonText: '模擬',
      cancelButtonText: '取消',
      didOpen: () => {
        const slot = document.getElementById('ar-sim-picker-slot');
        const picker = createPicker({
          options: actives.map((u) => ({ id: u.code, name: `${u.name}（${u.code}）` })),
          placeholder: '輸入姓名或帳號…',
          emptyText: '找不到符合的人員',
          ungroupedLabel: '在職人員',
          minWidth: 0,
          fluid: true,
          panelMaxHeight: CONFIG.LIST_MAX_HEIGHT,
          onSelect: (opt) => { picked = opt; },
        });
        slot.appendChild(picker.el);
        picker.el.querySelector('input')?.focus();
      },
      preConfirm: () => {
        if (!picked) { Swal.showValidationMessage('請從清單選一個人'); return false; }
        return picked;
      },
    });

    if (!isConfirmed || !picked) return;
    const employeeCode = picked.id;

    // Step 2：強制重新載入最新角色資料
    clearRoleCache();

    // Step 3：模擬
    Swal.fire({ title: '模擬中...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    const { ok, chain, error } = await simulateChain(employeeCode);
    Swal.close();

    // Step 4：顯示結果
    if (!ok) {
      await Swal.fire({
        icon: 'error',
        title: '無法模擬',
        text: error,
        confirmButtonText: '關閉',
      });
      return;
    }

    await Swal.fire({
      title: `${esc(picked.name)} 的簽核流程`,
      html: `<div class="ar-report">
               <div class="ar-meta">共 <strong>${chain.length}</strong> 關，由上往下依序簽核</div>
               <div class="ar-scroll">${renderChainResult(chain)}</div>
             </div>`,
      width: CONFIG.RESULT_WIDTH,
      confirmButtonText: '關閉',
    });
  };

  // -------------------------------------------------------------------
  // 列表頁插入按鈕
  // -------------------------------------------------------------------

  // 掛在共用工具列（core/09-tool-registry.js）的「query」群組，不再自己長一顆按鈕
  window.ApprovalRouting.ToolRegistry.register({
    id:    'simulator',
    group: 'query',
    label: '模擬器',
    hint:  '選一個人，看他送出申請後會經過哪些關卡',
    apps:  [APP_ID.ROLE_DEFINITION, APP_ID.EMPLOYEE_ENTRY],
    run:   runSimulator,
  });
})();
