/**
 * 角色表健檢工具 — 找循環鏈、斷鏈、孤立角色、空 holder
 *
 * 在角色定義表列表頁的「系統健檢」選單提供「角色表健檢」，
 * 點擊後掃描整張角色表，以報告方式呈現問題。
 *
 * 【問題類型】
 *   1. 循環鏈   — A→B→C→A，永遠走不到終點
 *   2. 斷鏈     — next_role_id 指向不存在的角色
 *   3. 孤立角色 — 沒有任何角色指向它（且不是任何員工的起點）；以關卡名稱為單位，
 *                同名記錄有一筆被用到就整組不列
 *   4. 空 holder — 角色沒有設定任何簽核者
 *   5. 無終點   — 鏈深度超過上限
 *   6. 同名不一致 — 同名角色（＝同一關）的下一關／終點／簽核模式設定不同
 *
 * 【依賴】
 *   - core/01-config.js（Config）
 *   - core/02-api-client.js（ApiClient）
 *   - core/04-utils.js（Utils）
 *   - core/09-tool-registry.js（ToolRegistry：工具列選單）
 *   - core/10-ui-theme.js（.ar-section、.ar-code 等報告樣式）
 *
 * 【變更履歷】
 *   2026-04-18  Jimmy/Claude  初版建立
 *   2026-08-31  Jimmy/Claude  新增第 6 條規則「同名角色設定一致性」（docs/05 評估 #4）
 *   2026-09-01  Jimmy/Claude  改名「體檢」→「系統健檢」、「健康檢查」→「角色表健檢」；
 *                              六類問題的 role_id／角色名稱全部改成可點連結，直接開該筆
 *                              記錄的編輯頁（&mode=edit）。斷鏈的 next_role_id 指向不存在
 *                              的角色，查不到記錄編號時退回純文字，不給假連結
 *   2026-12-03  Jimmy/Claude  孤立角色改以關卡名稱判斷（findOrphans）：同名記錄只有一筆被
 *                              起點／下一關指到，其餘同名記錄原本被誤列（一般員工一次列出 259 筆）；
 *                              686 起點改成分頁讀完，不再只讀前 500 筆
 *   2026-12-03  Jimmy/Claude  UI 改版：報告改用共用樣式，各類問題用左側色條＋筆數標籤區分輕重，
 *                              拿掉彩色圓點 emoji；標題改成「發現 N 個問題」
 */
(() => {
  'use strict';

  const { APP_ID, ROLE_FIELDS: RF, ENTRY_FIELDS: EF, CHECKBOX, HOLDER_TYPE_OPTIONS: HT } =
    window.ApprovalRouting.Config;
  const { getAllRoles, clearRoleCache } = window.ApprovalRouting.ApiClient;
  const { safeHandler } = window.ApprovalRouting.Utils;

  const MAX_DEPTH = 20;

  const CONFIG = Object.freeze({
    RECORD_PAGE: 500,   // records API 單次上限
  });

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /** 記錄編輯頁連結（與 apps/role-definition/05-detail-card.js 同一種寫法） */
  const editUrl = (recordId) =>
    `${location.origin}/k/${APP_ID.ROLE_DEFINITION}/show#record=${recordId}&mode=edit`;

  // -------------------------------------------------------------------
  // 檢查邏輯
  // -------------------------------------------------------------------

  /**
   * 686 啟用中起點記錄的 entry_role_id，一頁一頁讀到完
   * （原本只讀一次 limit 500，686 超過 500 筆時後面的人會被漏掉）
   * @returns {Promise<Set<string>>}
   */
  const fetchEntryRoleIds = async () => {
    const ids = new Set();
    for (let offset = 0; ; offset += CONFIG.RECORD_PAGE) {
      const { records } = await kintone.api(
        kintone.api.url('/k/v1/records.json', true), 'GET', {
          app: APP_ID.EMPLOYEE_ENTRY,
          fields: [EF.ENTRY_ROLE_ID],
          query: `${EF.IS_ACTIVE} in ("${CHECKBOX.ACTIVE}") limit ${CONFIG.RECORD_PAGE} offset ${offset}`,
        },
      );
      records.forEach((r) => { if (r[EF.ENTRY_ROLE_ID].value) ids.add(r[EF.ENTRY_ROLE_ID].value); });
      if (records.length < CONFIG.RECORD_PAGE) return ids;
    }
  };

  /**
   * 找出沒有人會用到的關卡（純函式，可測）
   *
   * 以「關卡名稱」為單位判斷：同名記錄是同一關（docs/對話脈絡.md §6.2、§6.3），
   * 一關有幾個人就有幾筆，起點和下一關只會指到其中一筆（通常是最先建的）。
   * 所以同名記錄只要有任何一筆被指成下一關或被當成起點，整組都算有人在用；
   * 整組都沒有人指到，才列出來（每筆記錄各一列，方便點進去處理）。
   * 沒有關卡名稱的記錄無從歸組，各自以代碼判斷。
   *
   * @param {Map<string, object>} roleMap role_id → 685 記錄
   * @param {Set<string>} entryRoleIds 686 起點用到的 role_id
   * @returns {Array<{roleId, roleName, recordId}>}
   */
  const findOrphans = (roleMap, entryRoleIds) => {
    const keyOf = (roleId, rec) => rec[RF.ROLE_NAME].value || `#${roleId}`;

    const usedIds = new Set(entryRoleIds);
    for (const rec of roleMap.values()) {
      if (rec[RF.NEXT_ROLE_ID].value) usedIds.add(rec[RF.NEXT_ROLE_ID].value);
    }

    const usedKeys = new Set();
    for (const [roleId, rec] of roleMap) {
      if (usedIds.has(roleId)) usedKeys.add(keyOf(roleId, rec));
    }

    const orphans = [];
    for (const [roleId, rec] of roleMap) {
      if (!usedKeys.has(keyOf(roleId, rec))) {
        orphans.push({ roleId, roleName: rec[RF.ROLE_NAME].value, recordId: rec.$id.value });
      }
    }
    return orphans;
  };

  /**
   * 執行完整的角色表健檢
   * @returns {Promise<Object>} 檢查報告
   */
  const runHealthCheck = async () => {
    // 強制重新載入最新資料
    clearRoleCache();
    const roleMap = await getAllRoles();

    const issues = {
      circular:     [],   // 循環鏈
      broken:       [],   // 斷鏈
      noHolder:     [],   // 空 holder
      orphan:       [],   // 孤立角色
      noEnd:        [],   // 超過深度限制
      inconsistent: [],   // 同名角色設定不一致
    };

    // role_id → 記錄編號，報告裡每個 role_id 都要能連到編輯頁。
    // 斷鏈的 next_role_id 指向不存在的角色，查不到就查不到，連結端要自己處理。
    const ridOf = (id) => roleMap.get(id)?.$id?.value ?? null;

    // --- Pass 1：逐角色掃描鏈結構 ---
    for (const [roleId, rec] of roleMap) {
      const isEnd = (rec[RF.IS_CHAIN_END].value ?? []).includes(CHECKBOX.CHAIN_END);
      const nextId = rec[RF.NEXT_ROLE_ID].value;
      const recordId = rec.$id.value;

      // 空 holder 檢查
      const holderType = rec[RF.HOLDER_TYPE].value;
      const groupVal = rec[RF.HOLDER_GROUP].value ?? [];
      const userVal  = rec[RF.HOLDER_USER].value ?? [];
      if (holderType === HT.GROUP && groupVal.length === 0) {
        issues.noHolder.push({ roleId, roleName: rec[RF.ROLE_NAME].value, recordId });
      }
      if (holderType === HT.USER && userVal.length === 0) {
        issues.noHolder.push({ roleId, roleName: rec[RF.ROLE_NAME].value, recordId });
      }

      // 非終點 + 斷鏈
      if (!isEnd && nextId && !roleMap.has(nextId)) {
        issues.broken.push({
          roleId,
          roleName: rec[RF.ROLE_NAME].value,
          nextRoleId: nextId,
          recordId,
        });
      }
    }

    // --- Pass 2：從每個角色走鏈，找循環 & 無終點 ---
    const checkedStarts = new Set();

    for (const [startId] of roleMap) {
      if (checkedStarts.has(startId)) continue;

      const visited = new Set();
      let currentId = startId;
      let depth = 0;
      let foundIssue = false;

      while (currentId && depth < MAX_DEPTH) {
        if (visited.has(currentId)) {
          issues.circular.push({
            startId, loopAt: currentId,
            startRecordId: ridOf(startId), loopRecordId: ridOf(currentId),
          });
          foundIssue = true;
          break;
        }
        visited.add(currentId);
        checkedStarts.add(currentId);
        depth++;

        const rec = roleMap.get(currentId);
        if (!rec) break; // 斷鏈，Pass 1 已記錄

        const isEnd = (rec[RF.IS_CHAIN_END].value ?? []).includes(CHECKBOX.CHAIN_END);
        if (isEnd) break;

        currentId = rec[RF.NEXT_ROLE_ID].value;
      }

      if (!foundIssue && depth >= MAX_DEPTH) {
        issues.noEnd.push({ startId, recordId: ridOf(startId) });
      }
    }

    // --- Pass 3：孤立角色（沒有任何關卡指向它、也不是任何員工的起點）---
    issues.orphan = findOrphans(roleMap, await fetchEntryRoleIds());

    // --- Pass 4：同名角色設定一致性 ---
    // 同名 role_name 就是同一關（docs/對話脈絡.md §6.2、§6.3），
    // 一關有幾位簽核者就有幾筆記錄——同名多筆是正常的。
    // 但既然是同一關，「下一關是誰」與「怎麼簽」就必須一致：
    // 不一致時，下拉以 role_name 去重的假設就破了，選同一個名字會走出兩條不同的鏈，
    // 而且畫面上完全看不出來。可用 tools/07-batch-next-role.js 統一。
    const byRoleName = new Map();
    for (const [roleId, rec] of roleMap) {
      const name = rec[RF.ROLE_NAME].value;
      if (!byRoleName.has(name)) byRoleName.set(name, []);
      byRoleName.get(name).push({ roleId, rec });
    }

    /** 同一關的三個關鍵設定壓成一個可比對的字串 */
    const settingKey = ({ rec }) => [
      rec[RF.NEXT_ROLE_ID].value || '',
      (rec[RF.IS_CHAIN_END].value ?? []).includes(CHECKBOX.CHAIN_END) ? 'END' : '',
      rec[RF.SIGNING_MODE].value || '',
    ].join('|');

    for (const [roleName, group] of byRoleName) {
      if (group.length < 2) continue;

      const first = settingKey(group[0]);
      if (group.every((g) => settingKey(g) === first)) continue;

      issues.inconsistent.push({
        roleName,
        records: group.map(({ roleId, rec }) => ({
          roleId,
          recordId:    rec.$id.value,
          nextRoleId:  rec[RF.NEXT_ROLE_ID].value || '（未設定）',
          nextRecordId: ridOf(rec[RF.NEXT_ROLE_ID].value),
          isEnd:       (rec[RF.IS_CHAIN_END].value ?? []).includes(CHECKBOX.CHAIN_END),
          signingMode: rec[RF.SIGNING_MODE].value || '（未設定）',
        })),
      });
    }

    return {
      totalRoles: roleMap.size,
      issues,
      hasIssues: Object.values(issues).some((arr) => arr.length > 0),
    };
  };

  // -------------------------------------------------------------------
  // 報告 UI
  // -------------------------------------------------------------------

  const renderReport = (report) => {
    const { totalRoles, issues, hasIssues } = report;

    if (!hasIssues) {
      return `<div class="ar-empty ar-empty--ok">全部 ${totalRoles} 個關卡都正常，沒有發現問題</div>`;
    }

    // role_id（等寬字型、淺底框）：有記錄編號就連到編輯頁，沒有（多半是斷鏈指向不存在的角色）就純文字
    const roleLink = (id, recordId) => recordId
      ? `<a class="ar-code" href="${editUrl(recordId)}" target="_blank" rel="noopener">${esc(id)}</a>`
      : `<span class="ar-code">${esc(id)}</span>`;

    // 角色名稱（粗體、藍色底線）：同上，有記錄編號才連結
    const nameLink = (name, recordId) => recordId
      ? `<a class="ar-link" href="${editUrl(recordId)}" target="_blank" rel="noopener">${esc(name)}</a>`
      : `<strong>${esc(name)}</strong>`;

    // 嚴重程度用左側色條＋筆數標籤表示：danger 紅、warning 琥珀、info 藍、neutral 灰
    const section = (title, tone, items, renderItem) => {
      if (items.length === 0) return '';
      const tagTone = tone === 'neutral' ? '' : ` ar-tag--${tone}`;
      return `
        <div class="ar-section ar-section--${tone}">
          <div class="ar-section__title">${title}<span class="ar-tag${tagTone}">${items.length} 筆</span></div>
          <ul class="ar-list">${items.map(renderItem).join('')}</ul>
        </div>`;
    };

    return `
      <div class="ar-report">
        <div class="ar-meta">共檢查 ${totalRoles} 個關卡，點名稱或代碼可以直接開那一筆來改</div>
        <div class="ar-scroll">
        ${section('流程繞圈（永遠簽不完）', 'danger', issues.circular,
          (i) => `<li>從 ${roleLink(i.startId, i.startRecordId)} 出發，繞一圈又回到 ${roleLink(i.loopAt, i.loopRecordId)}，單子會一直往上送、永遠結不了案</li>`)}
        ${section('同一關卡的設定前後不一致', 'danger', issues.inconsistent,
          (i) => `<li><strong>${esc(i.roleName)}</strong>（這一關有 ${i.records.length} 筆設定，但內容不一樣）
            <ul class="ar-sublist">
              ${i.records.map((r) => `<li>${roleLink(r.roleId, r.recordId)}　下一關 ${roleLink(r.nextRoleId, r.nextRecordId)}${r.isEnd ? '　<strong>終點</strong>' : ''}　${esc(r.signingMode)}</li>`).join('')}
            </ul>
            <span class="ar-note">可用「維護 → 批次設定下一關」把它們改成一致</span></li>`)}
        ${section('流程中斷（下一關找不到）', 'warning', issues.broken,
          (i) => `<li>${nameLink(i.roleName, i.recordId)}（${roleLink(i.roleId, i.recordId)}）的下一關 ${roleLink(i.nextRoleId)} 不存在，簽到這裡就接不下去</li>`)}
        ${section('沒有指定簽核者', 'warning', issues.noHolder,
          (i) => `<li>${nameLink(i.roleName, i.recordId)}（${roleLink(i.roleId, i.recordId)}）沒有指定由誰來簽，單子會卡在這一關</li>`)}
        ${section('沒有人會用到的關卡', 'info', issues.orphan,
          (i) => `<li>${nameLink(i.roleName, i.recordId)}（${roleLink(i.roleId, i.recordId)}）沒有任何關卡的下一關指向它，也沒有人以它為送單起點</li>`)}
        ${section('關卡太多，走不到終點', 'neutral', issues.noEnd,
          (i) => `<li>從 ${roleLink(i.startId, i.recordId)} 出發，連續經過 ${MAX_DEPTH} 關還沒結束，通常代表中間繞了圈</li>`)}
        </div>
      </div>`;
  };

  // -------------------------------------------------------------------
  // 入口
  // -------------------------------------------------------------------

  const runAndShow = async () => {
    Swal.fire({ title: '角色表健檢中...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    const report = await runHealthCheck();
    Swal.close();

    const issueCount = Object.values(report.issues).reduce((sum, arr) => sum + arr.length, 0);
    await Swal.fire({
      icon: report.hasIssues ? 'warning' : 'success',
      title: report.hasIssues ? `發現 ${issueCount} 個問題` : '角色表都正常',
      html: renderReport(report),
      width: 760,
      confirmButtonText: '關閉',
    });
  };

  // 純函式給測試用
  window.ApprovalRouting.HealthCheckInternals = Object.freeze({ findOrphans });

  // 掛在共用工具列（core/09-tool-registry.js）的「inspect」群組，不再自己長一顆按鈕
  window.ApprovalRouting.ToolRegistry.register({
    id:    'health-check',
    group: 'inspect',
    label: '角色表健檢',
    hint:  '找出繞圈、中斷、沒人用到、沒指定簽核者的關卡',
    apps:  [APP_ID.ROLE_DEFINITION],
    run:   runAndShow,
  });
})();
