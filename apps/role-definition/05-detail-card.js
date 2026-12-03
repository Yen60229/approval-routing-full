/**
 * 角色定義表 — 詳情頁自訂卡片 UI
 *
 * 【影響的欄位】
 *   - 隱藏所有原生欄位（detail.show）
 *   - chain_preview（space 欄位）：注入自訂卡片
 *   - #ar-chain-preview-slot：由 04-chain-preview.js 填入鏈預覽
 *
 * 【依賴】
 *   - core/01-config.js（Config）
 *   - core/04-utils.js（Utils.safeHandler）
 *   - apps/role-definition/04-chain-preview.js（渲染鏈預覽至 slot）
 *   - core/10-ui-theme.js（.ar-detail* 卡片樣式、.ar-tag、.ar-btn）
 *
 * 【變更履歷】
 *   2026-04-18  Jimmy/Claude  初版建立
 *   2026-04-19  Jimmy/Claude  終點角色隱藏鏈預覽；加入 CONFIG.CARD_MIN_WIDTH；加 box-shadow 對比灰底
 *   2026-04-19  Jimmy/Claude  改為 mountNativeUserField：將原生 holder_user DOM 移入卡片，保留原生 popup
 *   2026-12-03  Jimmy/Claude  UI 改版：卡片改用共用樣式（上緣主色條、米色標題列、膠囊編輯鈕），
 *                              狀態改用標籤、拿掉 emoji；群組成員改成可點的膠囊；名稱類文字先跳脫再顯示
 */
(() => {
  'use strict';

  const {
    ROLE_FIELDS: F,
    HOLDER_TYPE_OPTIONS: HT,
    CHECKBOX,
  } = window.ApprovalRouting.Config;
  const { safeHandler } = window.ApprovalRouting.Utils;

  const CONFIG = Object.freeze({
    CARD_MIN_WIDTH: '680px', // ← 卡片最小寬度，依需求調整
  });

  const ALL_FIELDS = [
    F.ROLE_NAME,
    F.ROLE_ID,
    F.HOLDER_TYPE,
    F.HOLDER_GROUP,
    F.HOLDER_USER,
    F.SIGNING_MODE,
    F.IS_CHAIN_END,
    F.IS_ACTIVE,
    F.NEXT_ROLE_ID,
  ];

  const hideAllFields = () => {
    ALL_FIELDS.forEach((code) => kintone.app.record.setFieldShown(code, false));
  };

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const row = (label, valueHtml) => `
    <div class="ar-detail__row">
      <div class="ar-detail__label">${label}</div>
      <div class="ar-detail__value">${valueHtml}</div>
    </div>`;

  // 「是」用綠色標籤，「否」用灰色標籤；文字本身就說清楚，不靠顏色或符號辨識
  const badge = (on, labelOn, labelOff) =>
    on
      ? `<span class="ar-tag ar-tag--success ar-tag--lg">${labelOn}</span>`
      : `<span class="ar-tag ar-tag--lg">${labelOff}</span>`;

  const sectionTitle = (text) => `<div class="ar-detail__section">${text}</div>`;

  const UNSET_HTML = '<span class="ar-detail__muted">（未設定）</span>';

  const fetchGroupMembersMap = async (groups) => {
    const map = {};
    await Promise.all(
      groups.map(async (g) => {
        try {
          // 【修正重點】User API 的路徑是 /v1/group/users，沒有 /k
          const resp = await kintone.api('/v1/group/users', 'GET', {
            code: g.code,
          });
          const users = resp.users || [];

          map[g.code] = users;
        } catch (error) {
          console.warn(
            `[AR-05] 無法取得群組 ${g.name || g.code} 的成員:`,
            error,
          );
          map[g.code] = []; // 發生例外時，確保後續 UI 渲染不會報錯
        }
      }),
    );
    return map;
  };
  const buildCardHtml = (record, groupMembersMap = {}) => {
    const roleName = record[F.ROLE_NAME].value || '（未命名）';
    const roleId = record[F.ROLE_ID].value || '';
    const holderType = record[F.HOLDER_TYPE].value || '';
    const isGroup = holderType === HT.GROUP;
    const signingMode = record[F.SIGNING_MODE].value || '—';
    const isEnd = (record[F.IS_CHAIN_END].value ?? []).includes(
      CHECKBOX.CHAIN_END,
    );
    const isActive = (record[F.IS_ACTIVE].value ?? []).includes(
      CHECKBOX.ACTIVE,
    );

    // 簽核者 chip
    let holderHtml = UNSET_HTML;
    if (isGroup) {
      const arr = record[F.HOLDER_GROUP].value ?? [];
      if (arr.length) {
        holderHtml = arr
          .map((g) => {
            const members = groupMembersMap[g.code] || [];

            // 成員做成可點的膠囊，點了開該同仁的個人資料（hover 樣式在 core/10 的 .ar-member）
            const membersHtml = members.length
              ? members
                  .map((m) => `
                <a class="ar-member" href="/users/${encodeURIComponent(m.code)}" target="_blank" rel="noopener"
                   title="查看 ${esc(m.name)} 的個人資料">${esc(m.name)}</a>`)
                  .join('')
              : '<span class="ar-detail__muted" style="font-size:15px;">（這個群組目前沒有成員）</span>';

            return `
            <div class="ar-group">
              <span class="ar-tag ar-tag--info ar-tag--lg" style="flex-shrink:0;">
                <img src="https://static.cybozu.com/contents/k/image/argo/form/userselect/group16.png" width="15" height="15" alt="">
                ${esc(g.name)}
              </span>
              ${membersHtml}
            </div>`;
          })
          .join('');
      }
    } else {
      const arr = record[F.HOLDER_USER].value ?? [];
      // 有值：用 slot 讓 mountNativeUserField() 把原生欄位移入；無值：顯示提示文字
      holderHtml = arr.length
        ? `<span id="ar-holder-user-native" style="display:inline-block;"></span>`
        : UNSET_HTML;
    }

    const editUrl = `/k/${kintone.app.getId()}/show#record=${kintone.app.record.getId()}&mode=edit`;

    // 終點角色：不顯示簽核鏈預覽區塊，但保留隱藏 slot 供 04-chain-preview.js 掛載（避免覆蓋卡片）
    const chainSection = isEnd
      ? `<div id="ar-chain-preview-slot" style="display:none;"></div>`
      : `${sectionTitle('簽核流程預覽')}
          <div id="ar-chain-preview-slot" style="min-height:60px;padding:4px 0 8px;"></div>`;

    return `
      <div class="ar-detail" style="min-width:${CONFIG.CARD_MIN_WIDTH};">

        <!-- 標題列：關卡名稱＋角色代碼，右邊是編輯鈕 -->
        <div class="ar-detail__head">
          <div>
            <div class="ar-detail__title">${esc(roleName)}</div>
            ${roleId ? `<div class="ar-detail__sub">角色代碼 <span class="ar-code">${esc(roleId)}</span></div>` : ''}
          </div>
          <a class="ar-btn ar-btn--primary" href="${editUrl}">編輯</a>
        </div>

        <!-- 內容區 -->
        <div class="ar-detail__body">

          ${sectionTitle('簽核者設定')}
          ${row(
            '簽核者類型',
            holderType
              ? `<span class="ar-tag ar-tag--lg ${isGroup ? 'ar-tag--info' : 'ar-tag--primary'}">${esc(holderType)}</span>`
              : UNSET_HTML,
          )}
          ${row('簽核者', holderHtml)}
          ${row('簽核模式', esc(signingMode))}

          ${sectionTitle('狀態')}
          ${row('是否終點', badge(isEnd, '是終點', '非終點'))}
          ${row('使用情況', badge(isActive, '啟用中', '停用'))}

          ${chainSection}

        </div>
      </div>`;
  };

  const findUserValueEl = () => {
    const fieldEl = document.querySelector(
      '[class*="control-user_select-field-gaia"]',
    );
    if (!fieldEl) return null;
    return (
      fieldEl.querySelector('[class*="control-value-gaia"]') ||
      fieldEl.querySelector('.entity-list-cybozu')
    );
  };

  const mountNativeUserField = () => {
    const slot = document.getElementById('ar-holder-user-native');
    if (!slot) {
      console.log('[AR-05] slot not found, skip');
      return;
    }

    const valueEl = findUserValueEl();
    if (!valueEl) {
      console.log('[AR-05] control-value-gaia not found in DOM');
      return;
    }

    const originalParent = valueEl.parentElement;
    slot.appendChild(valueEl);
    if (originalParent) originalParent.style.display = 'none';

    console.log('[AR-05] moved successfully. slot:', slot, 'valueEl:', valueEl);
  };

  // 動態注入 CSS 來解除 Kintone 原生版面的寬度封印
  const overrideKintoneLayoutWidth = () => {
    // 避免重複注入
    if (document.getElementById('ar-layout-override')) return;

    const style = document.createElement('style');
    style.id = 'ar-layout-override';
    style.innerHTML = `
      /* 針對詳情頁的外層容器解除 748px 限制 */
      .layout-gaia.showlayout-gaia {
        width: auto !important;
        /* 加上 max-width 保護，避免在大螢幕拉伸過度；margin: 0 auto 讓版面優雅置中 */
        max-width: 1100px !important;
        margin: 0 auto !important;
        padding: 0 24px; /* 兩側留一點呼吸空間 */
      }
    `;
    document.head.appendChild(style);
  };

  kintone.events.on(
    ['app.record.detail.show'],
    safeHandler(async (event) => {
      // 1. 解除版面寬度限制
      overrideKintoneLayoutWidth();
      document.getElementById('ar-next-role-container')?.remove();

      const isGroup = event.record[F.HOLDER_TYPE].value === HT.GROUP;
      const hasUsers = (event.record[F.HOLDER_USER].value ?? []).length > 0;
      const groupArr = event.record[F.HOLDER_GROUP].value ?? [];

      hideAllFields();

      const spaceEl = kintone.app.record.getSpaceElement('chain_preview');
      if (!spaceEl) return event;

      let groupMembersMap = {};

      // 若為群組模式且有選群組，則進行非同步 API 請求
      if (isGroup && groupArr.length > 0) {
        // [UX優化] 避免 API 延遲導致畫面空白，先顯示骨架或提示
        spaceEl.innerHTML = `
          <div class="ar-ui ar-empty">載入群組成員資料中…</div>`;

        groupMembersMap = await fetchGroupMembersMap(groupArr);
      }

      // 資料準備好後，正式渲染 UI
      spaceEl.innerHTML = buildCardHtml(event.record, groupMembersMap);

      if (!isGroup && hasUsers) {
        setTimeout(() => mountNativeUserField(), 0);
      }

      return event;
    }),
  );
})();
