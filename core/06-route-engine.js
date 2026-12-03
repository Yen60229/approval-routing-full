/**
 * P8 路由引擎 — buildChainForForm()：依表單路由設定表（form_route_config）逐段展開簽核鏈
 *
 * 【影響的欄位】
 *   - approver_chain（子表格）：展開結果，由標準 adapter 寫入各申請 App
 *
 * 【依賴】
 *   - core/01-config.js（Config：ROUTE_FIELDS / ROUTE_STEP_FIELDS / 段類型與簽核模式選項）
 *   - core/02-api-client.js（ApiClient：getRouteConfig / getEntryRoleId / ensureFresh）
 *   - core/03-chain-builder.js（Engine：walkSegment / finalizeChain / buildChain）
 *
 * 【設計】
 *   一條路由 = 若干「段」的有序拼接（docs/06 §2）：
 *     - 員工鏈段：沿申請人起點角色走 Linked List，走到指定 title_level 為止（含），
 *                 中途可跳過指定職稱層級（skip_title_levels）
 *     - 指定角色段：固定 role_id，與申請人無關
 *   查無路由或未啟用 → fallback 走現行 buildChain() 全鏈，已接入的 App 一行都不用改。
 *   循環偵測用同一個 visited Set 跨段共用（員工鏈段續走時撞到走過的關卡即報錯）。
 *   指定角色段指到申請人本人那一關則略過；同一個人簽兩次由 finalizeChain 去重，只留後面那一關。
 *   Phase 2（解析 holder）與 Phase 3（組裝子表格）直接複用 03 的 finalizeChain，不重寫。
 *
 * 【變更履歷】
 *   2026-08-31  Jimmy/Claude  初版（P8 Phase B）。docs/06 §4 兩個待決點採提案傾向：
 *                              連續兩關同一人保留兩關、個人段起點即截止職稱則個人段為空
 *   2026-09-01  Jimmy/Claude  修段接續兩個 bug：
 *                              ① 續接的員工鏈段傳 isEntrySegment:false，第一關命中截止職稱
 *                                 不再被當成「申請人自己」丟掉
 *                              ② personalCursor 區分 undefined／null，前段已到終點時明確報錯，
 *                                 不再退回起點重走而誤報「偵測到循環」
 *   2026-09-01  Jimmy/Claude  P8 Phase C：逐段展開抽為 expandRouteSegments（不解析 holder），
 *                              buildChainForForm 降為「展開 + finalizeChain」。
 *                              產生器算 K 值要展開 ~80 個起點角色，只需要鏈長
 *   2026-10-29  Jimmy/Claude  指定角色段的關卡狀態改讀 route_steps.step_state
 *                              （預設簽核中），不再一律停在經辦人確認中
 *   2026-12-03  Jimmy/Claude  起點段的第 1 關（申請人本人那一關）一律不簽；
 *                              起點段開始前先用 checkEntryRole 確認起點真的是本人那一關
 *   2026-12-03  Jimmy/Claude  指定角色段指到已經簽過的關卡（同名）或申請人本人那一關 → 略過，
 *                              不再報「跨段循環」。只算有簽的，員工鏈段跳過沒簽的關卡照樣可以指定
 *                              （交際費：員工鏈簽到總務部長的前一關，再指定總務課長、總務部長）
 *   2026-12-03  Jimmy/Claude  新增關卡條件 step_condition（例：預定使用金額 > 100000 才加總經理）。
 *                              送單時依申請單內容挑出要簽的段；欄位沒填、找不到、不是數字一律擋下，不猜
 *   2026-12-03  Jimmy/Claude  重複簽核改成「同一個人只留後面那一關」（finalizeChain 依簽核者去重）。
 *                              指定角色段不再因為前面簽過而略過，只略過申請人本人那一關。
 *                              expandRouteSegments 只看結構，算出來的關卡數可能比實際多（去重前）
 */
(() => {
  'use strict';

  const {
    ROLE_FIELDS: RF,
    ROUTE_FIELDS: RCF,
    ROUTE_STEP_FIELDS: RSF,
    SEGMENT_TYPE_OPTIONS: SEG,
    STEP_SIGNING_MODE_OPTIONS: SSM,
    STATUS_TEMPLATE: STATUS,
  } = window.ApprovalRouting.Config;

  const { getRole, getRouteConfig, getEntryRoleId, ensureFresh } =
    window.ApprovalRouting.ApiClient;

  const { walkSegment, finalizeChain, checkEntryRole } = window.ApprovalRouting.Engine;

  // -------------------------------------------------------------------
  // 內部工具
  // -------------------------------------------------------------------

  /**
   * 把子表格一列的 step_signing_mode 轉成 assembleChainStep 的覆寫值
   * @param {string} raw - 子表格欄位原值
   * @returns {string|null} null＝沿用角色表快照
   */
  const toSigningOverride = (raw) =>
    raw && raw !== SSM.INHERIT ? raw : null;

  /**
   * 取子表格一列的欄位值（容錯：欄位不存在時回預設）
   */
  const cell = (row, code, fallback = '') => row.value[code]?.value ?? fallback;

  // -------------------------------------------------------------------
  // 關卡條件（step_condition）：符合才簽
  // -------------------------------------------------------------------

  /** 大小比較只收數字；= / != 數字照數字比，否則照字串比 */
  const COMPARE_OPS = Object.freeze(['>=', '<=', '>', '<']);

  // 欄位代碼不含空白和 < > = !；運算子兩邊的空白可有可無；值可以加引號
  const CONDITION_RE = /^([^\s<>=!]+)\s*(>=|<=|!=|>|<|=)\s*(.+)$/;

  /** 「100,000」「100000」都當數字；空字串不是數字（Number('') 會變 0） */
  const toNumber = (v) => {
    const t = String(v ?? '').replace(/,/g, '').trim();
    return t !== '' && Number.isFinite(Number(t)) ? Number(t) : null;
  };

  /**
   * 解析關卡條件
   *
   * 一行一個條件，多行代表全部都要成立。空白行略過。
   *
   * @param {string} text - step_condition 的值
   * @returns {{ ok: boolean, conds: Array<{field: string, op: string, value: string}>, error: string|null }}
   *   conds 為空陣列＝沒有條件（一律要簽）
   */
  const parseCondition = (text) => {
    const conds = [];
    for (const raw of String(text ?? '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const m = line.match(CONDITION_RE);
      if (!m) {
        return {
          ok: false, conds: [],
          error: `條件「${line}」看不懂，格式是「欄位代碼 運算子 值」，例如「預定使用金額 > 100000」，運算子可用 > >= < <= = !=`,
        };
      }
      const [, field, op, rawValue] = m;
      const value = rawValue.trim().replace(/^(["'])(.*)\1$/, '$2');
      if (COMPARE_OPS.includes(op) && toNumber(value) === null) {
        return { ok: false, conds: [], error: `條件「${line}」：${op} 後面要是數字` };
      }
      conds.push({ field, op, value });
    }
    return { ok: true, conds, error: null };
  };

  /**
   * 用申請單的欄位值判斷條件是否成立
   *
   * 判斷不了一律回錯誤，不猜：猜錯就是少簽或多簽一關，而且沒人發現。
   *
   * @param {Array<{field, op, value}>} conds - parseCondition 的結果
   * @param {Object} record - 申請單 record（event.record 格式）
   * @returns {{ ok: boolean, match: boolean, error: string|null }}
   */
  const evaluateCondition = (conds, record) => {
    for (const { field, op, value } of conds) {
      const f = record?.[field];
      if (!f) {
        return { ok: false, match: false, error: `條件用到的欄位「${field}」在申請單上找不到，請 IT 檢查表單路由設定` };
      }
      const actual = f.value;
      const isEmpty = actual === null || actual === undefined || actual === '' ||
        (Array.isArray(actual) && actual.length === 0);
      if (isEmpty) {
        return { ok: false, match: false, error: `「${field}」沒有填，無法決定簽核流程，請填好再存檔` };
      }

      let hit;
      if (COMPARE_OPS.includes(op)) {
        const a = toNumber(actual);
        if (a === null) {
          return { ok: false, match: false, error: `「${field}」的值「${actual}」不是數字，無法比較大小` };
        }
        const b = toNumber(value);
        hit = op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b;
      } else if (Array.isArray(actual)) {
        // 核取方塊、複選：= 是「有勾這個選項」
        const has = actual.some((x) => (x?.code ?? x) === value);
        hit = op === '=' ? has : !has;
      } else {
        const a = toNumber(actual);
        const b = toNumber(value);
        const same = a !== null && b !== null ? a === b : String(actual) === value;
        hit = op === '=' ? same : !same;
      }
      if (!hit) return { ok: true, match: false, error: null };
    }
    return { ok: true, match: true, error: null };
  };

  // -------------------------------------------------------------------
  // 對外 API
  // -------------------------------------------------------------------

  /**
   * 逐段展開路由，取得「有序的角色關卡」——**不解析 holder、不組裝子表格**
   *
   * 抽出來的理由：產生器算 K 值時要對 686 的每一個 distinct 起點角色各展開一次
   * （約 80 次），只需要「鏈有多長」。若走完整的 buildChainForForm，每次都會
   * Promise.all 解析 holder（群組還要打 API），80 次的成本完全是白付的；
   * 而且任何一關暫時沒有簽核者就會 ok:false，K 值算不出來——但 K 是結構問題，
   * 與「今天那一關有沒有人」無關。
   *
   * @param {Object} routeConfig - form_route_config 記錄
   * @param {Object} p
   * @param {string} [p.employeeCode]  申請人代碼；需要員工鏈段時用它查起點
   * @param {string} [p.entryRoleId]   直接給定起點角色，給定時不查 686（產生器用）
   * @param {Object} [p.record]        申請單 record；有關卡設了條件（step_condition）時必填
   * @returns {Promise<{ ok: boolean, steps: Array<{role: Object, signingModeOverride: string|null}>, error: string|null }>}
   */
  const expandRouteSegments = async (routeConfig, { employeeCode, entryRoleId: givenEntryRoleId, record } = {}) => {
    const formAppId = routeConfig[RCF.FORM_APP_ID]?.value;

    const sortedRows = (routeConfig[RCF.ROUTE_STEPS]?.value ?? [])
      .slice() // 不動快取記錄
      .sort((a, b) => Number(cell(a, RSF.STEP_NO, 0)) - Number(cell(b, RSF.STEP_NO, 0)));

    if (sortedRows.length === 0) {
      return { ok: false, steps: [], error: `表單 ${formAppId} 的路由設定沒有任何關卡` };
    }

    // 先依申請單內容挑出要簽的列（條件不成立的整段拿掉），段號照設定表上的順序，錯誤訊息才對得上
    const stepRows = [];
    const stepLabels = [];
    for (let i = 0; i < sortedRows.length; i++) {
      const label = `第 ${i + 1} 段`;
      const parsed = parseCondition(cell(sortedRows[i], RSF.STEP_CONDITION));
      if (!parsed.ok) return { ok: false, steps: [], error: `${label}：${parsed.error}` };
      if (parsed.conds.length > 0) {
        if (!record) {
          return { ok: false, steps: [], error: `${label}有條件，需要申請單的資料才能判斷要不要簽` };
        }
        const res = evaluateCondition(parsed.conds, record);
        if (!res.ok) return { ok: false, steps: [], error: res.error };
        if (!res.match) continue;
      }
      stepRows.push(sortedRows[i]);
      stepLabels.push(label);
    }

    const visited = new Set();                 // 跨段共用，偵測跨段循環（沿鏈走過的，含跳過沒簽的）
    let ownName = null;                        // 申請人本人那一關的名稱（同名即同一關）
    const steps = [];                          // { role, signingModeOverride }
    let entryRoleId = givenEntryRoleId;        // undefined = 尚未查詢（惰性）
    // 員工鏈段的續接游標，三種狀態要分得清楚：
    //   undefined = 還沒有任何員工鏈段 → 下一個員工鏈段從申請人起點開始
    //   string    = 前一段結束後的「下一關」→ 續接
    //   null      = 前一段已走到簽核鏈終點 → 後面不該再有員工鏈段（設定錯誤）
    // 用 `?? 起點` 併掉 null 會讓它默默回頭重走申請人的鏈，撞上 visited 後
    // 報成「偵測到循環」，維護者會往完全錯的方向查。
    let personalCursor;

    const resolveEntry = async () => {
      if (entryRoleId === undefined) entryRoleId = await getEntryRoleId(employeeCode);
      return entryRoleId;
    };

    for (let i = 0; i < stepRows.length; i++) {
      const row = stepRows[i];
      const segType = cell(row, RSF.SEGMENT_TYPE);
      const rawMode = cell(row, RSF.STEP_SIGNING_MODE);
      const override = toSigningOverride(rawMode);
      const stepLabel = stepLabels[i];

      if (segType === SEG.EMPLOYEE_CHAIN) {
        // 註：舊的編號模型不接受員工鏈段指定「全員會簽」（位置浮動、產生器生不出 ALL 狀態）。
        // 固定狀態模型下會簽關卡一律停在「會簽中」，位置不再有影響，限制已解除。
        const isEntrySegment = personalCursor === undefined;

        if (!isEntrySegment && personalCursor === null) {
          return {
            ok: false, steps: [],
            error: `${stepLabel}（員工鏈段）：前面的員工鏈段已走到簽核鏈終點，後面不能再接員工鏈段。` +
                   `請改用指定角色段，或調整前一段的「簽到職稱為止」。`,
          };
        }

        const start = isEntrySegment ? await resolveEntry() : personalCursor;
        if (!start) {
          return { ok: false, steps: [], error: `員工 ${employeeCode} 未設定起點角色` };
        }
        if (isEntrySegment && employeeCode) {
          // 起點段的第 1 關一律不簽，前提是起點真的是本人那一關。
          // 只給起點、不給申請人（只看結構）時沒有人可以比對，不檢查
          const entryError = await checkEntryRole(start, employeeCode);
          if (entryError) return { ok: false, steps: [], error: entryError };
        }
        if (isEntrySegment) {
          // 本人那一關不簽，但要記下來：後面指定角色段剛好指到本人那一關時（例如總務課長
          // 自己送單、路由又指定總務課長），不能變成自己簽自己的單
          const entryRole = await getRole(start);
          if (entryRole) ownName = entryRole[RF.ROLE_NAME].value;
        }

        const stopAt = cell(row, RSF.STOP_AT_TITLE_LEVEL) || null;
        const skip = cell(row, RSF.SKIP_TITLE_LEVELS, []) || [];

        const seg = await walkSegment({
          startRoleId: start, visited,
          stopAtTitleLevel: stopAt, skipTitleLevels: skip,
          isEntrySegment,
        });
        if (!seg.ok) {
          return { ok: false, steps: [], error: `${stepLabel}：${seg.error}` };
        }

        for (const role of seg.roleRecords) {
          // 員工鏈段的關卡停在「簽核中」——使用者看得出這是主管在簽
          steps.push({ role, signingModeOverride: override, stepState: STATUS.APPROVING });
        }
        personalCursor = seg.nextRoleId;

      } else if (segType === SEG.FIXED_ROLE) {
        const roleId = cell(row, RSF.ROLE_ID);
        if (!roleId) {
          return { ok: false, steps: [], error: `${stepLabel}（指定角色段）未指定角色` };
        }
        const role = await getRole(roleId);
        if (!role) {
          return { ok: false, steps: [], error: `${stepLabel}：指定角色 ${roleId} 不存在或未啟用` };
        }

        // 就是申請人本人那一關 → 略過，不自己簽自己的單（例：總務課長自己送單）。
        // 跟前面重複的關卡這裡不處理：finalizeChain 會依簽核者去重，同一個人只留後面那一關
        if (role[RF.ROLE_NAME].value === ownName) continue;

        visited.add(roleId);
        // 指定角色不一定是經辦（可能是指定的部長、主管），停在哪個狀態由 736 設定；
        // 沒設定或欄位還沒加 → 簽核中
        const stepState = cell(row, RSF.STEP_STATE) === STATUS.HANDLER ? STATUS.HANDLER : STATUS.APPROVING;
        steps.push({ role, signingModeOverride: override, stepState });

      } else {
        return { ok: false, steps: [], error: `${stepLabel}：未知的段類型「${segType}」` };
      }
    }

    if (steps.length === 0) {
      return { ok: false, steps: [], error: `表單 ${formAppId} 的路由展開後沒有任何簽核關卡，請檢查 stop_at_title_level 設定` };
    }

    return { ok: true, steps, error: null };
  };

  /**
   * 依表單路由設定建構簽核鏈
   *
   * @param {string} employeeCode - 申請人的 kintone 使用者代碼
   * @param {number|string} formAppId - 申請 App 的 kintone App ID
   * @param {Object} [options]
   * @param {boolean} [options.forceFresh=false]
   *   true 時強制重新載入角色／起點／路由三個快取；正式 submit 前建議設 true
   * @param {Object} [options.record]
   *   申請單 record（event.record）。路由有關卡設了條件時必填，用來判斷要不要簽
   * @returns {Promise<{ ok: boolean, chain: Object[], error: string|null }>}
   *   契約與 buildChain 完全相同
   */
  const buildChainForForm = async (employeeCode, formAppId, { forceFresh = false, record } = {}) => {
    try {
      if (forceFresh) await ensureFresh();

      // 1. 查路由設定；查無或未啟用 → fallback 全鏈（向下相容）
      const routeConfig = await getRouteConfig(formAppId);
      if (!routeConfig) {
        return window.ApprovalRouting.buildChain(employeeCode);
      }

      // 2. 逐段展開
      const expanded = await expandRouteSegments(routeConfig, { employeeCode, record });
      if (!expanded.ok) {
        return { ok: false, chain: [], error: expanded.error };
      }

      // 3. 解析 holder → 擋空簽核者 → 組裝子表格（複用 03 的 finalizeChain）
      return finalizeChain(expanded.steps);

    } catch (err) {
      return { ok: false, chain: [], error: err.message ?? String(err) };
    }
  };

  /**
   * 建構目前登入使用者在指定表單的簽核鏈
   * @param {number|string} formAppId
   * @param {Object} [options] - 同 buildChainForForm
   */
  const buildChainForFormCurrentUser = (formAppId, options) =>
    buildChainForForm(kintone.getLoginUser().code, formAppId, options);

  // -------------------------------------------------------------------
  // 掛到全域
  // -------------------------------------------------------------------
  window.ApprovalRouting = window.ApprovalRouting || {};
  window.ApprovalRouting.buildChainForForm = buildChainForForm;
  window.ApprovalRouting.RouteEngine = Object.freeze({
    buildChainForForm,
    buildChainForFormCurrentUser,
    // 結構展開（不解析 holder）——tools/10 產生器算 K 值用，見 expandRouteSegments 的說明
    expandRouteSegments,
    // 關卡條件：736 送出檢查共用同一套解析，不另寫一份
    parseCondition,
    evaluateCondition,
  });
})();
