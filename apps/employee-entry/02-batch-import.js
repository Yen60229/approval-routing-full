/**
 * 員工起點對照表 — CSV 批量匯入 + dry-run 模式
 *
 * 在列表頁加入「批量匯入」按鈕，HR 可上傳 CSV 一次建立多筆員工起點。
 * CSV 格式：員工帳號,角色名稱（第一列為標題列）
 * 角色欄填 HR 看得懂的角色名稱（如 MIS_課長），程式查角色表轉成 role_id 寫入，
 * 與兩表 UI「代碼對 HR 完全隱藏」的原則一致。
 *
 * 【影響的欄位】
 *   - employee: 由 CSV 的員工帳號對應（dry-run 會驗證帳號存在於 kintone）
 *   - entry_role_id: 由 CSV 的角色名稱查表轉為 role_id 寫入
 *   - is_active: 預設勾選「啟用中」
 *
 * 【依賴】
 *   - core/01-config.js（Config）
 *   - core/04-utils.js（Utils）
 *   - core/10-ui-theme.js（.ar-btn、.ar-alert、.ar-report 等共用樣式）
 *
 * 【變更履歷】
 *   2026-04-18  Jimmy/Claude  初版建立
 *   2026-07-12  Jimmy/Claude  CSV 第二欄由 role_id 改為角色名稱（同名角色取代表 role_id，
 *                             與下拉去重邏輯一致）；dry-run 加驗員工帳號存在、
 *                             已有起點設定的員工列為跳過——匯入中斷後同一份 CSV
 *                             可直接重傳，不會產生重複記錄
 *   2026-08-19  Jimmy/Claude  dry-run 加驗「帳號已停用」（以登入名稱查得的 valid 為準），
 *                             離職又回鍋者提示改用新帳號的登入名稱
 *   2026-12-03  Jimmy/Claude  UI 改版：匯入鈕改主色膠囊鈕、說明字放大；匯入前檢查視窗改用共用樣式
 *                             （問題清單用黃色提示框、可匯入筆數放大），標題拿掉「Dry Run」；
 *                             問題清單內容先跳脫再顯示（內容來自 CSV）
 *   2026-12-03  Jimmy/Claude  選擇檔案改成自己的按鈕＋檔名框（原生欄位藏起來），沒選檔時匯入鈕不能按
 */
(() => {
  'use strict';

  const {
    APP_ID,
    ROLE_FIELDS: RF,
    ENTRY_FIELDS: F,
    CHECKBOX,
  } = window.ApprovalRouting.Config;
  const { safeHandler, kintoneApi, showSuccess, showWarning } = window.ApprovalRouting.Utils;

  const BTN_ID = 'ar-batch-import-btn';
  const INPUT_ID = 'ar-csv-file-input';

  const CONFIG = Object.freeze({
    DIALOG_WIDTH: 640,          // 匯入前檢查視窗寬度（px）
    ERROR_LIST_MAX_HEIGHT: 240, // 問題清單最大高度（px），超過就捲動
  });

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /**
   * 解析 CSV 文字內容
   * @param {string} text
   * @returns {Array<{row: number, employeeCode: string, roleName: string}>}
   */
  const parseCsv = (text) => {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return [];

    // 跳過標題列
    return lines.slice(1).map((line, idx) => {
      const cols = line.split(',').map((c) => c.trim());
      return {
        row: idx + 2, // 人類看的行號（標題是第 1 行）
        employeeCode: cols[0] || '',
        roleName: cols[1] || '',
      };
    });
  };

  /** 將陣列切成固定大小的批次（API 的 codes / in 查詢皆有筆數上限） */
  const chunk = (arr, size) => {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  };

  /**
   * 查詢員工帳號在 kintone 的存在與「使用狀態」
   *
   * 使用狀態一律以**登入名稱（code）**查得的 valid 為準，不用姓名判斷：
   * 離職又回鍋的同事會有舊停用帳號 + 新在職帳號，兩者姓名相同、登入名稱不同，
   * 用姓名比對會誤判成停用。
   *
   * @param {string[]} codes - 去重後的員工帳號清單
   * @returns {Promise<{existing: Set<string>, inactive: Map<string, string>}>}
   *   existing：存在的帳號集合；inactive：已停用的帳號 → 姓名
   */
  const fetchUserStatus = async (codes) => {
    const existing = new Set();
    const inactive = new Map();
    // User API 路徑不帶 /k、直接傳給 kintone.api（與 04-chain-preview 的
    // /v1/group/users 同一種呼叫方式，已在本專案實測可行）；codes 單次上限 100 筆
    const results = await Promise.all(
      chunk(codes, 100).map((part) =>
        kintone.api('/v1/users', 'GET', { codes: part }),
      ),
    );
    for (const resp of results) {
      for (const u of resp.users || []) {
        existing.add(u.code);
        if (u.valid === false) inactive.set(u.code, u.name || u.code);
      }
    }
    return { existing, inactive };
  };

  /**
   * 查詢哪些員工在本表已有起點設定（避免重複匯入；匯入中斷後可直接重傳同一份 CSV）
   * @param {string[]} codes - 去重後的員工帳號清單
   * @returns {Promise<Set<string>>} 已有記錄的帳號集合
   */
  const fetchAlreadyConfiguredCodes = async (codes) => {
    const found = new Set();
    // in 查詢的值不宜過長，每批 50 個帳號
    const results = await Promise.all(
      chunk(codes, 50).map((part) => {
        const list = part.map((c) => `"${c}"`).join(', ');
        return kintoneApi('/k/v1/records.json', 'GET', {
          app: APP_ID.EMPLOYEE_ENTRY,
          fields: [F.EMPLOYEE],
          query: `${F.EMPLOYEE} in (${list}) limit 500`,
        });
      }),
    );
    for (const resp of results) {
      for (const r of resp.records) {
        for (const u of r[F.EMPLOYEE]?.value || []) found.add(u.code);
      }
    }
    return found;
  };

  /**
   * 驗證匯入資料（dry-run）
   * 檢查六件事：空值、角色名稱存在、員工帳號存在、帳號未停用、
   * 本表已有起點（跳過）、CSV 內重複。
   * 角色以「名稱」比對並轉成 role_id（同名角色取第一筆為代表，與下拉去重邏輯一致）。
   * @param {Array} rows
   * @returns {Promise<{valid: Array, errors: Array<string>}>}
   */
  const validateRows = async (rows) => {
    const errors = [];
    const valid = [];

    // 啟用角色的 名稱 → role_id 對照（同名取第一筆為代表）
    const resp = await kintoneApi('/k/v1/records.json', 'GET', {
      app: APP_ID.ROLE_DEFINITION,
      fields: [RF.ROLE_ID, RF.ROLE_NAME],
      query: `${RF.IS_ACTIVE} in ("${CHECKBOX.ACTIVE}") limit 500`,
    });
    const roleIdByName = new Map();
    for (const r of resp.records) {
      const name = r[RF.ROLE_NAME].value;
      if (!roleIdByName.has(name)) roleIdByName.set(name, r[RF.ROLE_ID].value);
    }

    // 一次撈齊帳號相關資訊：kintone 使用者是否存在、本表是否已有起點
    const allCodes = [...new Set(rows.map((r) => r.employeeCode).filter(Boolean))];
    const [{ existing: existingUsers, inactive: inactiveUsers }, alreadyConfigured] =
      await Promise.all([
        fetchUserStatus(allCodes),
        fetchAlreadyConfiguredCodes(allCodes),
      ]);

    // 檢查重複的員工帳號
    const seen = new Map();

    for (const row of rows) {
      // 空值檢查
      if (!row.employeeCode) {
        errors.push(`第 ${row.row} 行：員工帳號為空`);
        continue;
      }
      if (!row.roleName) {
        errors.push(`第 ${row.row} 行：角色名稱為空`);
        continue;
      }

      // 角色名稱是否存在（比對啟用中角色）
      const roleId = roleIdByName.get(row.roleName);
      if (!roleId) {
        errors.push(`第 ${row.row} 行：角色「${row.roleName}」不存在或未啟用（請確認與角色表的名稱完全一致）`);
        continue;
      }

      // 員工帳號是否存在於 kintone
      if (!existingUsers.has(row.employeeCode)) {
        errors.push(`第 ${row.row} 行：員工帳號「${row.employeeCode}」在 kintone 中不存在`);
        continue;
      }

      // 帳號是否已停用（以登入名稱查得的 valid 為準，不用姓名判斷）
      if (inactiveUsers.has(row.employeeCode)) {
        errors.push(
          `第 ${row.row} 行：員工帳號「${row.employeeCode}」（${inactiveUsers.get(row.employeeCode)}）` +
          `已停用，無法送單；若本人已回任，請改用新帳號的登入名稱`,
        );
        continue;
      }

      // 本表已有該員工的起點設定 → 跳過（讓中斷後重傳同一份 CSV 成為安全操作）
      if (alreadyConfigured.has(row.employeeCode)) {
        errors.push(`第 ${row.row} 行：員工「${row.employeeCode}」已有起點設定，跳過（如需變更請直接編輯該筆記錄）`);
        continue;
      }

      // CSV 內重複檢查
      if (seen.has(row.employeeCode)) {
        errors.push(`第 ${row.row} 行：員工 ${row.employeeCode} 在 CSV 中重複（首次出現在第 ${seen.get(row.employeeCode)} 行）`);
        continue;
      }
      seen.set(row.employeeCode, row.row);

      valid.push({ ...row, roleId });
    }

    return { valid, errors };
  };

  /**
   * 執行批量新增（每次最多 100 筆，kintone API 限制）
   * @param {Array} rows
   * @returns {Promise<number>} 成功筆數
   */
  const executeBatchInsert = async (rows) => {
    let inserted = 0;
    const BATCH_SIZE = 100;

    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const batch = rows.slice(i, i + BATCH_SIZE);
      const records = batch.map((row) => ({
        [F.EMPLOYEE]: { value: [{ code: row.employeeCode }] },
        [F.ENTRY_ROLE_ID]: { value: row.roleId }, // dry-run 已由角色名稱轉出 role_id
        [F.IS_ACTIVE]: { value: [CHECKBOX.ACTIVE] },
      }));

      await kintoneApi('/k/v1/records.json', 'POST', {
        app: APP_ID.EMPLOYEE_ENTRY,
        records,
      });
      inserted += batch.length;
    }

    return inserted;
  };

  /**
   * 顯示 dry-run 結果，讓 HR 確認後才真正匯入
   * @param {Array} valid
   * @param {Array<string>} errors
   * @returns {Promise<boolean>} HR 是否確認執行
   */
  const showDryRunResult = async (valid, errors) => {
    // 問題清單內容來自 CSV，先跳脫再放進 HTML
    const errorHtml = errors.length > 0
      ? `<div class="ar-alert ar-alert--warning" style="margin-bottom:14px;"><div style="flex:1;min-width:0;">
           <strong>以下 ${errors.length} 筆有問題，匯入時會跳過：</strong>
           <div style="max-height:${CONFIG.ERROR_LIST_MAX_HEIGHT}px;overflow-y:auto;margin-top:6px;">
             <ul class="ar-list">${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
           </div>
         </div></div>`
      : '';

    const result = await Swal.fire({
      icon: errors.length > 0 ? 'warning' : 'info',
      title: '匯入前檢查',
      width: CONFIG.DIALOG_WIDTH,
      html: `
        <div class="ar-report">
          ${errorHtml}
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <span class="ar-tag ar-tag--success ar-tag--lg">可匯入 ${valid.length} 筆</span>
            ${errors.length > 0 ? `<span class="ar-tag ar-tag--warning ar-tag--lg">跳過 ${errors.length} 筆</span>` : ''}
          </div>
          <p class="ar-note" style="margin:14px 0 0;">確定要執行匯入嗎？</p>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: `確定匯入 ${valid.length} 筆`,
      cancelButtonText: '取消',
    });

    return result.isConfirmed;
  };

  /**
   * 主流程：讀取 CSV → dry-run → 確認 → 匯入
   */
  const handleImport = async () => {
    const input = document.getElementById(INPUT_ID);
    if (!input || !input.files || input.files.length === 0) {
      await showWarning('請選擇檔案', '請先選擇 CSV 檔案再點匯入。');
      return;
    }

    const file = input.files[0];
    if (!file.name.endsWith('.csv')) {
      await showWarning('格式錯誤', '請上傳 .csv 格式的檔案。');
      return;
    }

    const text = await file.text();
    const rows = parseCsv(text);

    if (rows.length === 0) {
      await showWarning('檔案為空', 'CSV 中沒有可匯入的資料（需至少 2 行：標題 + 資料）。');
      return;
    }

    // Dry-run 驗證
    Swal.fire({ title: '驗證中...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    const { valid, errors } = await validateRows(rows);
    Swal.close();

    if (valid.length === 0) {
      await showWarning('無可匯入資料', errors.join('\n'));
      return;
    }

    // 顯示 dry-run 結果
    const confirmed = await showDryRunResult(valid, errors);
    if (!confirmed) return;

    // 執行匯入
    Swal.fire({ title: '匯入中...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    const count = await executeBatchInsert(valid);
    Swal.close();

    await showSuccess(`成功匯入 ${count} 筆！`);

    // 清空檔案選擇 + 重新整理列表
    input.value = '';
    location.reload();
  };

  /**
   * 在列表頁插入匯入 UI
   */
  const mountImportUI = () => {
    if (document.getElementById(BTN_ID)) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'ar-ui';
    wrapper.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:8px 0;';

    // 原生檔案欄位外觀改不了（「選擇檔案／未選擇任何檔案」字小又跟瀏覽器語言走），
    // 所以藏起來，改用自己的按鈕＋檔名框；點按鈕時轉給原生欄位開檔案視窗
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.id = INPUT_ID;
    fileInput.accept = '.csv';
    fileInput.hidden = true;

    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'ar-btn ar-btn--secondary';
    pickBtn.textContent = '選擇 CSV 檔案';
    pickBtn.addEventListener('click', () => fileInput.click());

    // 檔名框：沒選檔時灰字提示，選了就顯示檔名
    const fileName = document.createElement('span');
    fileName.style.cssText =
      'display:inline-flex;align-items:center;min-width:200px;max-width:320px;height:40px;' +
      'padding:0 14px;box-sizing:border-box;border:1px dashed var(--ar-line-strong);border-radius:10px;' +
      'background:var(--ar-bg-soft);font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';

    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.textContent = '批量匯入';
    btn.type = 'button';
    btn.className = 'ar-btn ar-btn--primary';

    // 依目前選的檔案更新檔名框與匯入鈕（沒選檔就不能按匯入）
    const syncFileState = () => {
      const file = fileInput.files?.[0];
      fileName.textContent = file ? file.name : '尚未選擇檔案';
      fileName.title = file ? file.name : '';
      fileName.style.color = file ? 'var(--ar-ink)' : 'var(--ar-text-3)';
      fileName.style.borderStyle = file ? 'solid' : 'dashed';
      fileName.style.fontWeight = file ? '700' : '400';
      btn.disabled = !file;
    };
    fileInput.addEventListener('change', syncFileState);
    syncFileState();
    btn.addEventListener('click', async () => {
      try {
        await handleImport();
      } catch (err) {
        console.error('[ApprovalRouting] 批量匯入錯誤', err);
        await Swal.fire({
          icon: 'error',
          title: '匯入失敗',
          text: err.message,
          confirmButtonText: '確定',
        });
      }
    });

    const hint = document.createElement('span');
    hint.textContent = 'CSV 格式：員工帳號, 角色名稱（第一列為標題，例：jimmy001, MIS_課長）';
    hint.className = 'ar-note';

    wrapper.appendChild(fileInput);
    wrapper.appendChild(pickBtn);
    wrapper.appendChild(fileName);
    wrapper.appendChild(btn);
    wrapper.appendChild(hint);

    const headerSpace = document.querySelector('.gaia-argoui-app-index-toolbar') ||
                        document.querySelector('.contents-actionmenu-gaia');
    if (headerSpace) {
      headerSpace.appendChild(wrapper);
    }
  };

  // --- 事件綁定 ---

  kintone.events.on(
    ['app.record.index.show'],
    safeHandler(async (event) => {
      mountImportUI();
      return event;
    })
  );
})();
