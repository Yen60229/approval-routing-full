/**
 * 人事異動對照（kintone App 685 / 686）— 比對後台的「單位 × 職務」與角色表的設定
 *
 * 685 的一筆角色記錄＝「某個單位的某個職稱由誰擔任」，但單位與職稱是 HR 手動填的，
 * 後台（cybozu 組織設定）異動之後沒有任何機制會提醒。這支工具把兩邊對起來，
 * 找出對不上的記錄，並依成因分成三類——因為成因不同，改法完全相反：
 *
 *   ① 單位改名 — 同一個 unit_name 底下的人「全部」都指向同一個新單位名
 *        → 就地改 unit_name。role_id 不變，上游的 next_role_id 與 686 起點完全不受影響。
 *
 *   ② 關卡改名 — 同一個 role_name（＝同一關）的記錄「全部」都指向同一組新的單位／職稱
 *        → 就地改 unit_name / title_level，理由同上。
 *
 *   ③ 人員異動 — 同一關只有部分人對不上，代表是「人動了」（晉升、調單位）
 *        → **不能**就地改。role_name 是計算欄位會跟著變，但 role_id 不變，
 *          指向它的上一關就會無聲跳關接到新職級（walkSegment 純用 role_id 走鏈，
 *          見 core/03-chain-builder.js）。正解是換人接手：
 *            舊記錄的 holder_user 換成接任者（role_id 不動 → 鏈零影響），
 *            異動者另外掛到目標關卡（既有同名關卡就複製它的下一關新增一筆）。
 *          沒有接任者時才退回「停用舊記錄」，此時工具會先算出有幾個上游與幾筆 686
 *          起點指著它，在確認視窗醒目列出。
 *
 *   ④ 無法判定 — 後台沒設組織／職務，或後台單位名稱不在 685 的 unit_name 選項裡
 *        → 唯讀列出。這是後台或選項的資料問題，不是工具能替 HR 決定的。
 *
 * 【影響的欄位】
 *   - 685 unit_name / title_level：①② 就地改名（同群記錄一起改）
 *   - 685 holder_user：③ 換人接手（舊記錄換成接任者）
 *   - 685 is_active：③ 沒有接任者時停用舊記錄
 *   - 685 新增記錄：③ 異動者掛到目標關卡（role_id / unit_name / title_level /
 *     holder_type / holder_user / signing_mode / next_role_id / is_chain_end / is_active；
 *     role_name 是計算欄位不寫）
 *   - 686 entry_role_id：③ 異動者的送單起點若還指著舊關卡，一併改指到新記錄
 *
 * 【依賴】
 *   - core/01-config.js（Config）
 *   - core/04-utils.js（Utils）
 *   - core/08-directory.js（Directory：後台使用者／組織／職務 + 單位職稱對應）
 *
 * 【變更履歷】
 *   2026-09-01  Jimmy/Claude  初版建立
 *   2026-12-03  Jimmy/Claude  UI 改版：顏色改用 core/10-ui-theme.js 的色票（CSS 變數），12～13px 小字放大一階；
 *                             按鈕、關閉鈕、分頁、視窗外框改用共用樣式
 */
(() => {
  'use strict';

  const { APP_ID, ROLE_FIELDS: RF, ENTRY_FIELDS: EF, CHECKBOX,
          HOLDER_TYPE_OPTIONS: HT, SIGNING_MODE_OPTIONS: SM,
          ROLE_ID_PREFIX } = window.ApprovalRouting.Config;
  const { safeHandler, kintoneApi, showWarning } = window.ApprovalRouting.Utils;
  const { fetchAllUsers, fetchDirectory, fetchRoleFormFields,
          guessTitleLevel, guessUnitName } = window.ApprovalRouting.Directory;

  const CONFIG = Object.freeze({
    BTN_ID:      'ar-org-sync-btn',
    OVERLAY_ID:  'ar-org-sync-overlay',
    RECORD_PAGE: 500,   // records API 單次上限
    WRITE_BATCH: 100,   // records 批量寫入上限
    MIN_GROUP:   2,     // 判定「整批改名」的最小筆數：只有一筆時無從分辨改名或人員異動
  });

  /** 新建關卡時，「這一關就是終點」的特殊值（與 tools/05 同一種寫法） */
  const CHAIN_END_VALUE = '__CHAIN_END__';

  /** 目標關卡的 key：單位與職稱的配對（role_name 是計算欄位，不靠字串拼接判斷） */
  const stepKey = (unit, title) => `${unit}\u0000${title}`;

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const chunk = (arr, size) => {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  };

  // ═══════════════════════════════════════════════════════════════════
  // 純邏輯（單元測試涵蓋的部分）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 把後台的「單位 × 職務」配對，對應成 685 的 unit_name / title_level
   *
   * 兼任者有幾個組織就有幾組身分，逐組對應；對不到選項的留空字串，由呼叫端判斷。
   *
   * @param {Array<{unit: string, title: string}>} pairs - Directory.fetchDirectory 的 identityMap 值
   * @param {string[]} unitOptions
   * @param {string[]} titleOptions
   * @returns {Array<{rawUnit, rawTitle, unit, title, titleExact}>}
   */
  const mapIdentities = (pairs = [], unitOptions = [], titleOptions = []) =>
    pairs.map(({ unit, title }) => {
      const guessed = guessTitleLevel(title, titleOptions);
      return {
        rawUnit:    unit || '',
        rawTitle:   title || '',
        unit:       guessUnitName(unit, unitOptions),
        title:      guessed.value,
        titleExact: guessed.exact,
      };
    });

  /**
   * 一筆角色記錄 vs 這個人在後台的所有身分
   *
   * 兼任者只要**有任何一組身分**與記錄相符，就算相符——那筆記錄對應的正是那個兼任身分。
   * 對不上時挑一組最接近的當作目標：先找「單位對得上」的（＝原地升遷／降調），
   * 再找「職稱對得上」的（＝平調到別的單位），都沒有才算整個位置都換了。
   *
   * @returns {{status: string, target: {unit, title}|null, identity: Object|null}}
   *   status：match（相符）／title（職稱變）／unit（單位變）／both（都變）
   *           ／unmapped（後台的值對不到 685 選項）／no_identity（後台查無組織）
   */
  const diffRecord = (record, identities = []) => {
    if (!identities.length) return { status: 'no_identity', target: null, identity: null };

    // ① 完全相符（含兼任的任一組）
    const matched = identities.find((id) => id.unit === record.unitName && id.title === record.titleLevel);
    if (matched) return { status: 'match', target: null, identity: matched };

    // ② 單位對得上、職稱不同 → 原地升遷／降調
    const sameUnit = identities.find((id) => id.unit && id.unit === record.unitName && id.title);
    if (sameUnit) {
      return { status: 'title', target: { unit: record.unitName, title: sameUnit.title }, identity: sameUnit };
    }

    // ③ 職稱對得上、單位不同 → 平調
    const sameTitle = identities.find((id) => id.title && id.title === record.titleLevel && id.unit);
    if (sameTitle) {
      return { status: 'unit', target: { unit: sameTitle.unit, title: record.titleLevel }, identity: sameTitle };
    }

    // ④ 兩邊都不同，但至少有一組能完整對應到 685 選項
    const usable = identities.find((id) => id.unit && id.title);
    if (usable) {
      return { status: 'both', target: { unit: usable.unit, title: usable.title }, identity: usable };
    }

    // ⑤ 後台有資料，但單位名稱或職務對不到 685 的選項 → 交給 HR / IT 判斷
    return { status: 'unmapped', target: null, identity: identities[0] };
  };

  /**
   * 依成因分類
   *
   * 判定順序是「範圍大的先吃」：整個單位改名 → 整關改名 → 剩下的才是人員異動。
   * 兩種改名都要求群內**全部**記錄一致指向同一個目標；只要有一個人還對得上舊設定，
   * 就代表舊設定仍然存在，那是人動了，不是名字換了。
   *
   * @param {Array} diffs - [{ record, status, target }]，含 match 的那些（當分母）
   * @returns {{unitRenames: Array, stepRenames: Array, personMoves: Array, undecidable: Array}}
   */
  const classifyDiffs = (diffs) => {
    const consumed = new Set();
    const has = (d) => Boolean(d.target && d.target.unit && d.target.title);

    // ── ① 單位改名：以「現行 unit_name」分群
    const byUnit = new Map();
    for (const d of diffs) {
      const u = d.record.unitName;
      if (!u) continue;
      if (!byUnit.has(u)) byUnit.set(u, []);
      byUnit.get(u).push(d);
    }

    const unitRenames = [];
    for (const [fromUnit, group] of byUnit) {
      if (group.length < CONFIG.MIN_GROUP) continue;
      const moved = group.filter((d) => has(d) && d.target.unit !== fromUnit);
      if (moved.length !== group.length) continue;              // 有人還在舊單位 → 不是改名
      const targets = new Set(moved.map((d) => d.target.unit));
      if (targets.size !== 1) continue;                          // 各奔東西 → 不是改名
      unitRenames.push({ fromUnit, toUnit: [...targets][0], diffs: moved });
      moved.forEach((d) => consumed.add(d));
    }

    // ── ② 關卡改名：以 role_name 分群（單位改名已吃掉的不再處理）
    const byRole = new Map();
    for (const d of diffs) {
      if (consumed.has(d)) continue;
      const n = d.record.roleName;
      if (!n) continue;
      if (!byRole.has(n)) byRole.set(n, []);
      byRole.get(n).push(d);
    }

    const stepRenames = [];
    for (const [roleName, group] of byRole) {
      if (group.length < CONFIG.MIN_GROUP) continue;
      const moved = group.filter(has);
      if (moved.length !== group.length) continue;
      const keys = new Set(moved.map((d) => stepKey(d.target.unit, d.target.title)));
      if (keys.size !== 1) continue;
      stepRenames.push({
        roleName,
        fromUnit:  group[0].record.unitName,
        fromTitle: group[0].record.titleLevel,
        toUnit:    moved[0].target.unit,
        toTitle:   moved[0].target.title,
        diffs: moved,
      });
      moved.forEach((d) => consumed.add(d));
    }

    // ── ③ 剩下的：有目標的是人員異動，沒目標的無法判定
    const personMoves = [];
    const undecidable = [];
    for (const d of diffs) {
      if (consumed.has(d) || d.status === 'match') continue;
      if (has(d)) personMoves.push(d);
      else undecidable.push(d);
    }

    return { unitRenames, stepRenames, personMoves, undecidable };
  };

  /**
   * 改名會不會撞到既有的關卡
   *
   * 撞名＝改完之後兩批記錄的 role_name 相同（在本系統就是同一關），但它們的
   * next_role_id 各走各的。這種狀態 tools/01 健康檢查會報「同名不一致」，
   * 所以改名前先算出來，在確認視窗提醒先用 tools/07 統一下一關。
   *
   * @param {Array} targets   - 即將改名的記錄（要有 recordId / nextRoleId / isChainEnd）
   * @param {Array} allRoles  - 685 全部啟用記錄
   * @returns {{clash: boolean, existing: Array, nextConflict: boolean}}
   */
  const detectNameClash = (targets, allRoles, toUnit, toTitle) => {
    const ids = new Set(targets.map((t) => t.recordId));
    const existing = allRoles.filter((r) =>
      !ids.has(r.recordId) && r.unitName === toUnit && r.titleLevel === toTitle);
    if (!existing.length) return { clash: false, existing: [], nextConflict: false };

    const nextOf = (r) => (r.isChainEnd ? '(終點)' : r.nextRoleId || '');
    const nexts = new Set([...existing, ...targets].map(nextOf));
    return { clash: true, existing, nextConflict: nexts.size > 1 };
  };

  /**
   * 誰指著這筆記錄：上游角色 + 以它為起點的員工
   *
   * 停用一筆記錄之前一定要問這件事——walkSegment 只認 role_id，
   * 記錄一停用，快取就載不到它，指著它的鏈當場斷掉。
   *
   * @returns {{inboundRoles: Array, inboundEntries: Array}}
   */
  const findInboundRefs = (allRoles, entries, roleId) => ({
    inboundRoles:   allRoles.filter((r) => r.roleId !== roleId && r.nextRoleId === roleId),
    inboundEntries: entries.filter((e) => e.entryRoleId === roleId),
  });

  /**
   * 就地改名的寫入計畫（①②共用）：只改 unit_name / title_level
   * @param {Array} records - 要改的記錄
   * @param {{unit: string, title: string|null}} to - title 給 null 表示只改單位
   */
  const planRename = (records, to) => records.map((r) => ({
    id: r.recordId,
    record: {
      [RF.UNIT_NAME]: { value: to.unit },
      ...(to.title === null ? {} : { [RF.TITLE_LEVEL]: { value: to.title } }),
    },
  }));

  /**
   * 人員異動的寫入計畫（一列一個人）
   *
   * @param {Object} p
   * @param {Object} p.record          - 異動者目前掛著的 685 記錄
   * @param {{unit, title}} p.target   - 後台看到的新單位／職稱
   * @param {Object|null} p.successor  - 接任者 { code, name }；null＝沒有接任者，停用舊記錄
   * @param {Object|null} p.template   - 目標關卡的既有代表記錄（沿用它的下一關）；null＝新建關卡
   * @param {string} p.newRoleId       - 新記錄的 role_id
   * @param {string} [p.nextValue]     - 新建關卡時 HR 指定的下一關（CHAIN_END_VALUE 表示終點）
   * @param {Array} [p.ownEntries]     - 這個人在 686 的起點記錄（指著舊關卡的才要改）
   * @returns {{puts: Array, posts: Array, entryPuts: Array, notes: string[]}}
   */
  const planPersonMove = ({ record, target, successor, template, newRoleId, nextValue, ownEntries = [] }) => {
    const puts = [];
    const posts = [];
    const entryPuts = [];
    const notes = [];

    // ① 舊記錄：有接任者就換人（role_id 不動，鏈零影響）；沒有就停用
    if (successor) {
      puts.push({ id: record.recordId, record: { [RF.HOLDER_USER]: { value: [{ code: successor.code }] } } });
      notes.push(`「${record.roleName}」的簽核者改為 ${successor.name}`);
    } else {
      puts.push({ id: record.recordId, record: { [RF.IS_ACTIVE]: { value: [] } } });
      notes.push(`「${record.roleName}」沒有接任者，該筆記錄取消啟用中`);
    }

    // ② 目標關卡：既有同名關卡沿用它的下一關，否則用 HR 指定的
    const next = template
      ? (template.isChainEnd
        ? { [RF.NEXT_ROLE_ID]: { value: '' }, [RF.IS_CHAIN_END]: { value: [CHECKBOX.CHAIN_END] } }
        : { [RF.NEXT_ROLE_ID]: { value: template.nextRoleId }, [RF.IS_CHAIN_END]: { value: [] } })
      : (nextValue === CHAIN_END_VALUE
        ? { [RF.NEXT_ROLE_ID]: { value: '' }, [RF.IS_CHAIN_END]: { value: [CHECKBOX.CHAIN_END] } }
        : { [RF.NEXT_ROLE_ID]: { value: nextValue || '' }, [RF.IS_CHAIN_END]: { value: [] } });

    posts.push({
      [RF.ROLE_ID]:      { value: newRoleId },
      [RF.UNIT_NAME]:    { value: target.unit },
      [RF.TITLE_LEVEL]:  { value: target.title },
      [RF.HOLDER_TYPE]:  { value: HT.USER },
      [RF.HOLDER_USER]:  { value: [{ code: record.holderCode }] },
      [RF.HOLDER_GROUP]: { value: [] },
      // 一筆一人，簽核模式沿用目標關卡；沒有樣板時用「任一人簽」（與 05 新建記錄一致）
      [RF.SIGNING_MODE]: { value: template?.signingMode || SM.ANY },
      [RF.IS_ACTIVE]:    { value: [CHECKBOX.ACTIVE] },
      ...next,
    });
    notes.push(`${record.holderName} 掛到「${target.unit} - ${target.title}」（${newRoleId}）`);

    // ③ 這個人自己的送單起點若還指著舊關卡，一起改指到新記錄
    for (const e of ownEntries) {
      if (e.entryRoleId !== record.roleId) continue;
      entryPuts.push({ id: e.recordId, record: { [EF.ENTRY_ROLE_ID]: { value: newRoleId } } });
      notes.push(`${record.holderName} 在 686 的送單起點改為 ${newRoleId}`);
    }

    return { puts, posts, entryPuts, notes };
  };

  // ═══════════════════════════════════════════════════════════════════
  // 資料讀取
  // ═══════════════════════════════════════════════════════════════════

  /** kintone records 通用分頁撈全量 */
  const fetchRecordsAll = async (app, fields, condition) => {
    const all = [];
    let offset = 0;
    while (true) {
      const resp = await kintoneApi('/k/v1/records.json', 'GET', {
        app, fields,
        query: `${condition} limit ${CONFIG.RECORD_PAGE} offset ${offset}`,
      });
      all.push(...resp.records);
      if (resp.records.length < CONFIG.RECORD_PAGE) break;
      offset += CONFIG.RECORD_PAGE;
    }
    return all;
  };

  /** 685 啟用中的角色記錄（含群組型：撞名檢查與上游計算都要看全部） */
  const fetchRoles = async () => {
    const recs = await fetchRecordsAll(
      APP_ID.ROLE_DEFINITION,
      ['$id', RF.ROLE_ID, RF.ROLE_NAME, RF.UNIT_NAME, RF.TITLE_LEVEL, RF.HOLDER_TYPE,
        RF.HOLDER_USER, RF.NEXT_ROLE_ID, RF.IS_CHAIN_END, RF.SIGNING_MODE],
      `${RF.IS_ACTIVE} in ("${CHECKBOX.ACTIVE}")`,
    );
    return recs.map((rec) => {
      const holder = (rec[RF.HOLDER_USER]?.value || [])[0] || null;
      return {
        recordId:    rec.$id.value,
        roleId:      rec[RF.ROLE_ID]?.value || '',
        roleName:    rec[RF.ROLE_NAME]?.value || '',
        unitName:    rec[RF.UNIT_NAME]?.value || '',
        titleLevel:  rec[RF.TITLE_LEVEL]?.value || '',
        holderType:  rec[RF.HOLDER_TYPE]?.value || '',
        holderCode:  holder?.code || '',
        holderName:  holder?.name || holder?.code || '',
        nextRoleId:  rec[RF.NEXT_ROLE_ID]?.value || '',
        isChainEnd:  (rec[RF.IS_CHAIN_END]?.value || []).includes(CHECKBOX.CHAIN_END),
        signingMode: rec[RF.SIGNING_MODE]?.value || '',
      };
    });
  };

  /** 686 啟用中的起點記錄 */
  const fetchEntries = async () => {
    const recs = await fetchRecordsAll(
      APP_ID.EMPLOYEE_ENTRY,
      ['$id', EF.EMPLOYEE, EF.ENTRY_ROLE_ID],
      `${EF.IS_ACTIVE} in ("${CHECKBOX.ACTIVE}")`,
    );
    return recs.map((rec) => ({
      recordId:    rec.$id.value,
      employee:    ((rec[EF.EMPLOYEE]?.value || [])[0] || {}).code || '',
      entryRoleId: rec[EF.ENTRY_ROLE_ID]?.value || '',
    }));
  };

  /** 下一個可用的 role_id 流水號（與 tools/05 同一套規則：4 碼補零） */
  const nextRoleSeq = async () => {
    const recs = await fetchRecordsAll(APP_ID.ROLE_DEFINITION, ['$id', RF.ROLE_ID], 'order by $id asc');
    let max = 0;
    for (const rec of recs) {
      const val = rec[RF.ROLE_ID]?.value || '';
      if (!val.startsWith(ROLE_ID_PREFIX)) continue;
      const num = Number(val.slice(ROLE_ID_PREFIX.length));
      if (Number.isInteger(num) && num > max) max = num;
    }
    return max + 1;
  };

  const makeRoleId = (seq) => `${ROLE_ID_PREFIX}${String(seq).padStart(4, '0')}`;

  /**
   * 掃描：把三份資料兜起來，算出四個分類
   * @returns {Promise<Object>} model
   */
  const scan = async () => {
    const [{ actives, inactives }, { identityMap }, roles, entries, roleForm] = await Promise.all([
      fetchAllUsers(), fetchDirectory(), fetchRoles(), fetchEntries(), fetchRoleFormFields(),
    ]);

    const validCodes = new Set(actives.map((u) => u.code));
    const nameByCode = new Map([...actives, ...inactives].map((u) => [u.code, u.name]));

    // 只比對「指定個人 + 帳號仍使用中」的記錄：
    // 群組型的成員由 IT 在後台維護，停用帳號歸 tools/05 的 D 區處理，這裡不重複報。
    const personal = roles.filter((r) =>
      r.holderType === HT.USER && r.holderCode && validCodes.has(r.holderCode));

    const diffs = personal.map((record) => {
      const identities = mapIdentities(
        identityMap.get(record.holderCode) || [], roleForm.unitOptions, roleForm.titleOptions);
      const result = diffRecord(record, identities);
      return {
        record: { ...record, holderName: nameByCode.get(record.holderCode) || record.holderName },
        identities,
        ...result,
      };
    });

    const mismatched = diffs.filter((d) => d.status !== 'match');
    const classified = classifyDiffs(diffs);

    // 目標關卡（單位×職稱）→ 既有記錄，供「掛到既有關卡」沿用下一關
    const stepIndex = new Map();
    for (const r of roles) {
      if (!r.unitName || !r.titleLevel) continue;
      const k = stepKey(r.unitName, r.titleLevel);
      if (!stepIndex.has(k)) stepIndex.set(k, []);
      stepIndex.get(k).push(r);
    }

    // 每個人在 686 的起點記錄
    const entriesByCode = new Map();
    for (const e of entries) {
      if (!e.employee) continue;
      if (!entriesByCode.has(e.employee)) entriesByCode.set(e.employee, []);
      entriesByCode.get(e.employee).push(e);
    }

    // 後台身分 →「單位×職稱」→ 這一關在後台是誰（推薦接任者用：舊關卡在後台的其他人）
    const usersByStep = new Map();
    for (const u of actives) {
      for (const idn of mapIdentities(identityMap.get(u.code) || [], roleForm.unitOptions, roleForm.titleOptions)) {
        if (!idn.unit || !idn.title) continue;
        const k = stepKey(idn.unit, idn.title);
        if (!usersByStep.has(k)) usersByStep.set(k, []);
        usersByStep.get(k).push(u);
      }
    }

    return {
      roles, entries, roleForm, actives, diffs, classified, stepIndex, entriesByCode, usersByStep,
      summary: {
        scanned: personal.length,
        mismatched: mismatched.length,
        unitRenames: classified.unitRenames.length,
        stepRenames: classified.stepRenames.length,
        personMoves: classified.personMoves.length,
        undecidable: classified.undecidable.length,
      },
    };
  };

  // ═══════════════════════════════════════════════════════════════════
  // 寫入
  // ═══════════════════════════════════════════════════════════════════

  const putRecords = async (app, records) => {
    for (const part of chunk(records, CONFIG.WRITE_BATCH)) {
      await kintoneApi('/k/v1/records.json', 'PUT', { app, records: part });
    }
  };

  const postRecords = async (app, records) => {
    for (const part of chunk(records, CONFIG.WRITE_BATCH)) {
      await kintoneApi('/k/v1/records.json', 'POST', { app, records: part });
    }
  };

  /**
   * 套用人員異動
   *
   * 寫入順序：先新增目標關卡的記錄 → 再改 686 起點 → 最後才動舊記錄。
   * 中途失敗時，鏈上「多一個新關卡」比「舊的人已經被換掉、新的還沒建」安全得多，
   * 而且重掃一次就能接續處理（同 tools/09 先引用後本體的理由）。
   */
  const applyPersonMoves = async (plans) => {
    const posts     = plans.flatMap((p) => p.posts);
    const entryPuts = plans.flatMap((p) => p.entryPuts);
    const puts      = plans.flatMap((p) => p.puts);

    if (posts.length)     await postRecords(APP_ID.ROLE_DEFINITION, posts);
    if (entryPuts.length) await putRecords(APP_ID.EMPLOYEE_ENTRY, entryPuts);
    if (puts.length)      await putRecords(APP_ID.ROLE_DEFINITION, puts);

    return { created: posts.length, entryUpdated: entryPuts.length, updated: puts.length };
  };

  // ═══════════════════════════════════════════════════════════════════
  // UI
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 可打字搜尋的下拉（與 tools/05 / 07 同一套互動：過濾 + ↑↓ + Enter）
   * @param {Array<{value: string, label: string, sub?: string}>} items
   * @param {{placeholder?: string, minWidth?: string, value?: string}} opts
   * @param {Function} onChange - 收到選中的 item（或 null）
   */
  const buildCombo = (items, opts, onChange) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:relative; display:inline-block;';

    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.placeholder = opts.placeholder || '輸入關鍵字搜尋…';
    input.style.cssText =
      `font-size:14px; padding:7px 9px; min-width:${opts.minWidth || '200px'}; box-sizing:border-box; ` +
      'border:1px solid var(--ar-line-strong); border-radius:6px;';

    const panel = document.createElement('div');
    panel.style.cssText =
      'position:absolute; top:calc(100% + 4px); left:0; min-width:260px; max-height:260px; ' +
      'overflow-y:auto; background:#fff; border:1px solid var(--ar-line-strong); border-radius:6px; ' +
      'box-shadow:var(--ar-shadow-pop); z-index:20; display:none;';

    let selected = items.find((i) => i.value === opts.value) || null;
    if (selected) input.value = selected.label;

    let matches = [];
    let active = -1;

    const close = () => { panel.style.display = 'none'; active = -1; };

    const paint = () => {
      panel.innerHTML = matches.length
        ? matches.map((m, i) => `
            <div data-idx="${i}" style="padding:7px 10px; cursor:pointer; font-size:14px;
                 ${i === active ? 'background:var(--ar-info-bg);' : ''}">
              ${esc(m.label)}
              ${m.sub ? `<span style="color:var(--ar-text-3); font-size:13px; margin-left:6px;">${esc(m.sub)}</span>` : ''}
            </div>`).join('')
        : '<div style="padding:10px; color:var(--ar-text-3); font-size:14px;">找不到符合的項目</div>';
      panel.style.display = 'block';
    };

    const open = (kw) => {
      // 英數字不分大小寫（打 jim 要搜得到 Jim）
      const k = String(kw || '').trim().toLowerCase();
      matches = k ? items.filter((i) => `${i.label}${i.sub || ''}`.toLowerCase().includes(k)) : items.slice(0, 50);
      active = matches.length ? 0 : -1;
      paint();
    };

    const choose = (idx) => {
      selected = matches[idx];
      input.value = selected.label;
      close();
      onChange(selected);
    };

    input.addEventListener('focus', () => open(''));
    input.addEventListener('input', () => {
      if (!input.value.trim() && selected) { selected = null; onChange(null); }
      open(input.value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (panel.style.display === 'none') open(input.value);
        if (!matches.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
        paint();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (panel.style.display !== 'none' && active >= 0) choose(active);
      } else if (e.key === 'Escape') {
        close();
        input.value = selected?.label || '';
      }
    });
    input.addEventListener('blur', () => {
      setTimeout(() => { close(); input.value = selected?.label || ''; }, 200);
    });
    panel.addEventListener('mousedown', (e) => {
      const idx = e.target.closest('[data-idx]')?.dataset.idx;
      if (idx !== undefined) { e.preventDefault(); choose(Number(idx)); }
    });

    wrap.append(input, panel);
    return { el: wrap, get: () => selected };
  };

  /** 確認視窗：條列即將寫入的內容（太長只顯示前 20 條） */
  const confirmPlan = async (title, notes, warnHtml = '') => {
    const shown = notes.slice(0, 20).map((n) => `<li style="margin:3px 0;">${esc(n)}</li>`).join('');
    const more = notes.length > 20 ? `<p style="color:var(--ar-text-2);">…以及其他 ${notes.length - 20} 項</p>` : '';
    const result = await Swal.fire({
      icon: 'question',
      title,
      html: `<div style="text-align:left; font-size:14px; max-height:46vh; overflow-y:auto;">
               ${warnHtml}
               <ul style="padding-left:20px; margin:8px 0;">${shown}</ul>
               ${more}
             </div>`,
      width: 680,
      showCancelButton: true,
      confirmButtonText: '確定寫入',
      cancelButtonText: '取消',
    });
    return result.isConfirmed;
  };

  /** 同一關的代表記錄：取記錄編號最小的那筆（與 tools/05 挑樣板的規則一致） */
  const pickTemplate = (list = []) =>
    [...list].sort((a, b) => Number(a.recordId) - Number(b.recordId))[0] || null;

  const TAB_DEFS = [
    { key: 'unit',   label: '單位改名' },
    { key: 'step',   label: '關卡改名' },
    { key: 'person', label: '人員異動' },
    { key: 'other',  label: '無法判定' },
  ];

  const showPanel = (model, reload) => {
    document.getElementById(CONFIG.OVERLAY_ID)?.remove();

    const { classified, summary } = model;
    const counts = {
      unit:   summary.unitRenames,
      step:   summary.stepRenames,
      person: summary.personMoves,
      other:  summary.undecidable,
    };

    const overlay = document.createElement('div');
    overlay.id = CONFIG.OVERLAY_ID;
    overlay.style.cssText =
      'position:fixed; inset:0; background:rgba(29,28,26,.55); z-index:1050; display:flex; ' +
      'align-items:center; justify-content:center;';

    const panel = document.createElement('div');
    panel.style.cssText =
      'background:#fff; border-radius:20px; font-family:var(--ar-font); color:var(--ar-text); width:min(1180px, 96vw); height:min(780px, 93vh); ' +
      'display:flex; flex-direction:column; padding:20px 24px; box-shadow:var(--ar-shadow-pop);';
    panel.className = 'ar-tool-panel';

    panel.innerHTML = `
      <div style="display:flex; align-items:center; margin-bottom:4px;">
        <h2 class="ar-modal__title">人事異動對照</h2>
        <span style="font-size:14px; color:var(--ar-text-2); margin-left:12px;">
          比對了 ${summary.scanned} 筆「指定個人」的角色記錄，其中 ${summary.mismatched} 筆與後台不符
        </span>
        <button data-role="close" title="關閉（Esc）"
          class="ar-modal-close" style="margin-left:auto;">✕</button>
      </div>

      <div data-role="tabs" class="ar-tabs" style="margin:12px 0 10px; align-self:flex-start;"></div>
      <div data-role="body" style="flex:1; overflow-y:auto; border:1px solid var(--ar-line); border-radius:12px; padding:12px;"></div>
      <div data-role="footer" style="display:flex; gap:12px; align-items:center; margin-top:12px; flex-wrap:wrap;"></div>
    `;

    const tabsEl   = panel.querySelector('[data-role="tabs"]');
    const bodyEl   = panel.querySelector('[data-role="body"]');
    const footerEl = panel.querySelector('[data-role="footer"]');

    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    panel.querySelector('[data-role="close"]').addEventListener('click', close);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

    let current = TAB_DEFS.find((t) => counts[t.key] > 0)?.key || 'unit';

    const renderTabs = () => {
      tabsEl.innerHTML = TAB_DEFS.map((t) => `
        <button data-tab="${t.key}" class="ar-tab${current === t.key ? ' is-active' : ''}" role="tab"
          aria-selected="${current === t.key}">
          ${t.label}${counts[t.key] ? `（${counts[t.key]}）` : ''}
        </button>`).join('');
    };

    tabsEl.addEventListener('click', (e) => {
      const key = e.target.closest('[data-tab]')?.dataset.tab;
      if (!key || key === current) return;
      current = key;
      render();
    });

    // ── 改名分頁（①②共用）
    const renderRenameTab = (kind) => {
      const groups = kind === 'unit' ? classified.unitRenames : classified.stepRenames;
      footerEl.innerHTML = '';

      if (!groups.length) {
        bodyEl.innerHTML = `<p style="padding:24px; color:var(--ar-text-2); font-size:15px; text-align:center;">
          沒有偵測到${kind === 'unit' ? '整個單位一起改名' : '整關一起改名'}的情形。</p>`;
        return;
      }

      bodyEl.innerHTML = `
        <p style="font-size:14px; color:var(--ar-text-2); margin:0 0 12px;">
          ${kind === 'unit'
            ? '這些單位底下的<b>每一位</b>簽核者，後台都指向同一個新單位名稱，判定為單位改名。'
            : '這一關的<b>每一位</b>簽核者，後台都指向同一組新的單位／職稱，判定為關卡改名。'}
          就地改欄位即可：<b>角色代碼不變，上一關的設定與員工送單起點完全不受影響</b>。
        </p>
        <div data-role="cards" style="display:flex; flex-direction:column; gap:12px;"></div>`;

      const cards = bodyEl.querySelector('[data-role="cards"]');

      groups.forEach((g, gi) => {
        const records = g.diffs.map((d) => d.record);
        const clashes = kind === 'unit'
          ? [...new Set(records.map((r) => r.titleLevel))]
            .map((t) => ({ title: t, ...detectNameClash(records, model.roles, g.toUnit, t) }))
            .filter((c) => c.clash)
          : [{ title: g.toTitle, ...detectNameClash(records, model.roles, g.toUnit, g.toTitle) }]
            .filter((c) => c.clash);

        const card = document.createElement('div');
        card.style.cssText = 'border:1px solid var(--ar-line); border-radius:8px; padding:14px 16px;';
        card.innerHTML = `
          <div style="font-size:16px; font-weight:700; margin-bottom:6px;">
            ${kind === 'unit'
            ? `${esc(g.fromUnit)} <span style="color:var(--ar-success-text);">→</span> ${esc(g.toUnit)}`
            : `${esc(g.fromUnit)} - ${esc(g.fromTitle)} <span style="color:var(--ar-success-text);">→</span> ${esc(g.toUnit)} - ${esc(g.toTitle)}`}
          </div>
          <div style="font-size:14px; color:var(--ar-text-2); margin-bottom:8px;">影響 ${records.length} 筆記錄：
            ${esc(records.slice(0, 8).map((r) => `${r.roleName}／${r.holderName}`).join('、'))}
            ${records.length > 8 ? ` …等 ${records.length} 筆` : ''}
          </div>
          ${clashes.length ? `
            <div style="font-size:14px; color:var(--ar-warning-text); background:var(--ar-warning-bg); border:1px solid var(--ar-warning-line);
                        border-radius:6px; padding:8px 10px; margin-bottom:8px;">
              ⚠ 改名後會與既有關卡同名（${esc(clashes.map((c) => `${g.toUnit} - ${c.title}`).join('、'))}）。
              ${clashes.some((c) => c.nextConflict)
            ? '而且兩邊的「下一關」設定不同 —— 同名就是同一關，設定不一致會被健康檢查判為錯誤，建議先用「批次設定下一關」統一。'
            : '兩邊的下一關一致，合併後不會有矛盾。'}
            </div>` : ''}
          <button data-gi="${gi}" class="ar-btn ar-btn--success">套用改名（${records.length} 筆）</button>`;
        cards.appendChild(card);
      });

      cards.addEventListener('click', async (e) => {
        const gi = e.target.closest('[data-gi]')?.dataset.gi;
        if (gi === undefined) return;
        const g = groups[Number(gi)];
        const records = g.diffs.map((d) => d.record);
        const to = kind === 'unit' ? { unit: g.toUnit, title: null } : { unit: g.toUnit, title: g.toTitle };
        const notes = records.map((r) => kind === 'unit'
          ? `${r.roleName}（${r.holderName}）的單位改為「${g.toUnit}」`
          : `${r.roleName}（${r.holderName}）改為「${g.toUnit} - ${g.toTitle}」`);

        if (!await confirmPlan('確認改名', notes)) return;
        try {
          Swal.fire({ title: '寫入中…', didOpen: () => Swal.showLoading(), allowOutsideClick: false });
          await putRecords(APP_ID.ROLE_DEFINITION, planRename(records, to));
          Swal.close();
          await Swal.fire({ icon: 'success', title: `已更新 ${records.length} 筆`, timer: 1600, showConfirmButton: false });
          close();
          await reload();
        } catch (err) {
          Swal.close();
          await showWarning('寫入失敗', err?.message || String(err));
        }
      });
    };

    // ── ③ 人員異動
    const rowState = new Map();   // recordId → { checked, successor, nextValue }

    const renderPersonTab = () => {
      const rows = classified.personMoves;
      footerEl.innerHTML = '';

      if (!rows.length) {
        bodyEl.innerHTML = '<p style="padding:24px; color:var(--ar-text-2); font-size:15px; text-align:center;">沒有偵測到人員異動。</p>';
        return;
      }

      bodyEl.innerHTML = `
        <p style="font-size:14px; color:var(--ar-text-2); margin:0 0 12px;">
          同一關只有部分人與後台不符 ＝ <b>人動了</b>。做法是<b>換人接手</b>：
          舊記錄的簽核者換成接任者（角色代碼不動，簽核流程完全不受影響），這個人另外掛到新關卡。
          <b>沒有填接任者</b>的話，舊記錄會被取消啟用中，指著它的上游與起點就會斷掉 —— 「影響」欄有數字時務必先安排接任者。
        </p>
        <table style="width:100%; border-collapse:collapse; font-size:14px;">
          <thead>
            <tr style="background:var(--ar-bg-soft);">
              <th style="padding:8px; width:36px;"></th>
              <th style="padding:8px; text-align:left;">簽核者</th>
              <th style="padding:8px; text-align:left;">目前的關卡</th>
              <th style="padding:8px; text-align:left;">後台看到的</th>
              <th style="padding:8px; text-align:left; min-width:260px;">要掛到</th>
              <th style="padding:8px; text-align:left; min-width:220px;">接任者（留空＝停用舊記錄）</th>
              <th style="padding:8px; text-align:left; width:110px;">影響</th>
            </tr>
          </thead>
          <tbody data-role="tbody"></tbody>
        </table>`;

      const tbody = bodyEl.querySelector('[data-role="tbody"]');

      const nextOptions = [
        { value: CHAIN_END_VALUE, label: '（這一關就是終點）' },
        ...[...new Map(model.roles.map((r) => [r.roleName, r])).values()]
          .sort((a, b) => a.roleName.localeCompare(b.roleName, 'zh-Hant'))
          .map((r) => ({ value: r.roleId, label: r.roleName, sub: r.roleId })),
      ];

      const renderRows = () => {
        tbody.innerHTML = rows.map((d, i) => {
          const r = d.record;
          const st = rowState.get(r.recordId) || {};
          const tplList = model.stepIndex.get(stepKey(d.target.unit, d.target.title)) || [];
          const tpl = pickTemplate(tplList);
          const refs = findInboundRefs(model.roles, model.entries, r.roleId);
          const idn = d.identity || {};

          return `
            <tr data-i="${i}" style="border-top:1px solid var(--ar-line); vertical-align:top;">
              <td style="padding:8px; text-align:center;">
                <input type="checkbox" data-check="${esc(r.recordId)}" ${st.checked ? 'checked' : ''}>
              </td>
              <td style="padding:8px;">
                <div style="font-weight:600;">${esc(r.holderName)}</div>
                <div style="color:var(--ar-text-3); font-size:13px;">${esc(r.holderCode)}</div>
              </td>
              <td style="padding:8px;">
                <div>${esc(r.roleName)}</div>
                <div style="color:var(--ar-text-3); font-size:13px;">${esc(r.roleId)}</div>
              </td>
              <td style="padding:8px;">
                <div>${esc(idn.rawUnit || '（無組織）')}</div>
                <div style="color:var(--ar-text-2); font-size:13px;">職務：${esc(idn.rawTitle || '（未設定）')}
                  ${idn.title && !idn.titleExact ? '<span style="color:var(--ar-warning-text);">（推測）</span>' : ''}</div>
              </td>
              <td style="padding:8px;">
                <div style="font-weight:600;">${esc(d.target.unit)} - ${esc(d.target.title)}</div>
                ${tpl
            ? `<div style="color:var(--ar-success-text); font-size:13px;">既有關卡，沿用它的下一關
                       ${esc(tpl.isChainEnd ? '（終點）' : tpl.nextRoleId || '（未設定）')}</div>`
            : `<div style="color:var(--ar-warning-text); font-size:13px; margin-bottom:4px;">角色定義表還沒有這一關，會新建 → 請指定下一關</div>
                     <span data-slot="next" data-id="${esc(r.recordId)}"></span>`}
              </td>
              <td style="padding:8px;"><span data-slot="succ" data-id="${esc(r.recordId)}"></span></td>
              <td style="padding:8px; font-size:13px; color:${refs.inboundRoles.length + refs.inboundEntries.length ? 'var(--ar-danger-text)' : 'var(--ar-text-3)'};">
                上游 ${refs.inboundRoles.length}<br>起點 ${refs.inboundEntries.length}
              </td>
            </tr>`;
        }).join('');

        // 兩種下拉都要在 innerHTML 之後才掛得上（狀態存在 rowState，重繪不會掉）
        rows.forEach((d) => {
          const r = d.record;
          const st = rowState.get(r.recordId) || {};
          const oldStep = stepKey(r.unitName, r.titleLevel);
          const candidates = (model.usersByStep.get(oldStep) || []).filter((u) => u.code !== r.holderCode);
          const candidateCodes = new Set(candidates.map((u) => u.code));
          const succItems = [
            ...candidates.map((u) => ({ value: u.code, label: u.name, sub: `後台就在這一關・${u.code}` })),
            ...model.actives
              .filter((u) => u.code !== r.holderCode && !candidateCodes.has(u.code))
              .map((u) => ({ value: u.code, label: u.name, sub: u.code })),
          ];

          const succSlot = tbody.querySelector(`[data-slot="succ"][data-id="${CSS.escape(r.recordId)}"]`);
          if (succSlot) {
            const combo = buildCombo(succItems, {
              placeholder: '不填＝停用舊記錄', minWidth: '210px', value: st.successor?.code,
            }, (item) => {
              const s = rowState.get(r.recordId) || {};
              rowState.set(r.recordId, { ...s, successor: item ? { code: item.value, name: item.label } : null });
              updateFooter();
            });
            succSlot.appendChild(combo.el);
          }

          const nextSlot = tbody.querySelector(`[data-slot="next"][data-id="${CSS.escape(r.recordId)}"]`);
          if (nextSlot) {
            const combo = buildCombo(nextOptions, {
              placeholder: '選這一關之後要簽誰…', minWidth: '240px', value: st.nextValue,
            }, (item) => {
              const s = rowState.get(r.recordId) || {};
              rowState.set(r.recordId, { ...s, nextValue: item ? item.value : '' });
              updateFooter();
            });
            nextSlot.appendChild(combo.el);
          }
        });
      };

      tbody.addEventListener('change', (e) => {
        const rid = e.target.dataset?.check;
        if (!rid) return;
        const s = rowState.get(rid) || {};
        rowState.set(rid, { ...s, checked: e.target.checked });
        updateFooter();
      });

      footerEl.innerHTML = `
        <button data-role="apply" class="ar-btn ar-btn--success">套用勾選的異動</button>
        <span data-role="hint" style="font-size:14px; color:var(--ar-text-3);"></span>`;

      const applyBtn = footerEl.querySelector('[data-role="apply"]');
      const hintEl   = footerEl.querySelector('[data-role="hint"]');

      const picked = () => rows.filter((d) => rowState.get(d.record.recordId)?.checked);

      const updateFooter = () => {
        const list = picked();
        const missingNext = list.filter((d) => {
          const tpl = pickTemplate(model.stepIndex.get(stepKey(d.target.unit, d.target.title)) || []);
          return !tpl && !rowState.get(d.record.recordId)?.nextValue;
        });
        applyBtn.disabled = !list.length || missingNext.length > 0;
        applyBtn.style.opacity = applyBtn.disabled ? '0.5' : '1';
        hintEl.textContent = missingNext.length
          ? `⚠ 有 ${missingNext.length} 列要新建關卡但還沒指定下一關`
          : (list.length ? `已勾選 ${list.length} 人` : '');
        hintEl.style.color = missingNext.length ? 'var(--ar-danger-text)' : 'var(--ar-text-3)';
      };

      applyBtn.addEventListener('click', async () => {
        const list = picked();
        if (!list.length) return;

        // 沒有接任者且有人指著舊記錄 → 斷鏈警告（仍可繼續，但要看得見）
        const risky = list.map((d) => ({
          d, refs: findInboundRefs(model.roles, model.entries, d.record.roleId),
        })).filter(({ d, refs }) =>
          !rowState.get(d.record.recordId)?.successor &&
          (refs.inboundRoles.length + refs.inboundEntries.length) > 0);

        const warnHtml = risky.length ? `
          <div style="color:var(--ar-danger-text); background:var(--ar-danger-bg); border:1px solid var(--ar-danger-line); border-radius:6px; padding:10px;">
            ⚠ 有 ${risky.length} 筆<b>沒有接任者</b>，舊記錄會被停用，但目前還有人指著它：<br>
            ${risky.slice(0, 6).map(({ d, refs }) =>
          `・${esc(d.record.roleName)}（${esc(d.record.roleId)}）：上一關 ${refs.inboundRoles.length} 個、員工送單起點 ${refs.inboundEntries.length} 筆`).join('<br>')}
            <br>這些流程會在下一次送單時建立失敗，請改填接任者，或先用「維護 → 批次設定下一關」把上一關改指到別的關卡。
          </div>` : '';

        try {
          Swal.fire({ title: '計算中…', didOpen: () => Swal.showLoading(), allowOutsideClick: false });
          let seq = await nextRoleSeq();
          const plans = list.map((d) => {
            const st = rowState.get(d.record.recordId) || {};
            const tpl = pickTemplate(model.stepIndex.get(stepKey(d.target.unit, d.target.title)) || []);
            return planPersonMove({
              record: d.record,
              target: d.target,
              successor: st.successor || null,
              template: tpl,
              newRoleId: makeRoleId(seq++),
              nextValue: st.nextValue,
              ownEntries: model.entriesByCode.get(d.record.holderCode) || [],
            });
          });
          Swal.close();

          const notes = plans.flatMap((p) => p.notes);
          if (!await confirmPlan('確認人員異動', notes, warnHtml)) return;

          Swal.fire({ title: '寫入中…', didOpen: () => Swal.showLoading(), allowOutsideClick: false });
          const res = await applyPersonMoves(plans);
          Swal.close();
          await Swal.fire({
            icon: 'success',
            title: '已套用',
            text: `新增 ${res.created} 筆角色、更新 ${res.updated} 筆角色、${res.entryUpdated} 筆起點`,
          });
          close();
          await reload();
        } catch (err) {
          Swal.close();
          await showWarning('寫入失敗', err?.message || String(err));
        }
      });

      renderRows();
      updateFooter();
    };

    // ── ④ 無法判定（唯讀）
    const renderOtherTab = () => {
      footerEl.innerHTML = '';
      const rows = classified.undecidable;
      if (!rows.length) {
        bodyEl.innerHTML = '<p style="padding:24px; color:var(--ar-text-2); font-size:15px; text-align:center;">沒有無法判定的記錄。</p>';
        return;
      }
      bodyEl.innerHTML = `
        <p style="font-size:14px; color:var(--ar-text-2); margin:0 0 12px;">
          後台沒設組織／職務，或後台的單位名稱不在角色定義表（685）的「單位」選項裡。
          前者請 IT 到 cybozu 後台補，後者請確認角色定義表的單位選項與後台組織名稱是否完全一致（單位必須一字不差）。
        </p>
        <table style="width:100%; border-collapse:collapse; font-size:14px;">
          <thead><tr style="background:var(--ar-bg-soft);">
            <th style="padding:8px; text-align:left;">簽核者</th>
            <th style="padding:8px; text-align:left;">目前的關卡</th>
            <th style="padding:8px; text-align:left;">後台單位</th>
            <th style="padding:8px; text-align:left;">後台職務</th>
            <th style="padding:8px; text-align:left;">原因</th>
          </tr></thead>
          <tbody>${rows.map((d) => {
        const idn = d.identity || {};
        return `<tr style="border-top:1px solid var(--ar-line);">
                <td style="padding:8px;">${esc(d.record.holderName)}</td>
                <td style="padding:8px;">${esc(d.record.roleName)}</td>
                <td style="padding:8px;">${esc(idn.rawUnit || '—')}</td>
                <td style="padding:8px;">${esc(idn.rawTitle || '—')}</td>
                <td style="padding:8px; color:var(--ar-warning-text);">
                  ${d.status === 'no_identity' ? '後台查不到所屬組織' : '後台的單位或職務對不到角色定義表的選項'}
                </td>
              </tr>`;
      }).join('')}</tbody>
        </table>`;
    };

    const render = () => {
      renderTabs();
      if (current === 'unit' || current === 'step') renderRenameTab(current);
      else if (current === 'person') renderPersonTab();
      else renderOtherTab();
    };

    render();
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
  };

  const runTool = async () => {
    Swal.fire({ title: '掃描中…', text: '正在讀取後台組織與角色設定', didOpen: () => Swal.showLoading(), allowOutsideClick: false });
    const model = await scan();
    Swal.close();

    if (!model.summary.mismatched) {
      await Swal.fire({
        icon: 'success',
        title: '全部對得上',
        text: `比對了 ${model.summary.scanned} 筆「指定個人」的角色記錄，單位與職稱都與後台一致。`,
      });
      return;
    }
    showPanel(model, runTool);
  };

  // ═══════════════════════════════════════════════════════════════════
  // 掛按鈕
  // ═══════════════════════════════════════════════════════════════════

  // 掛在共用工具列（core/09-tool-registry.js）的「inspect」群組，不再自己長一顆按鈕
  window.ApprovalRouting.ToolRegistry.register({
    id:    'org-sync-check',
    group: 'inspect',
    label: '人事異動對照',
    hint:  '找出職稱或單位與公司後台對不上的人，並協助修正',
    apps:  [APP_ID.ROLE_DEFINITION, APP_ID.EMPLOYEE_ENTRY],
    run:   runTool,
  });

  window.ApprovalRouting = window.ApprovalRouting || {};
  window.ApprovalRouting.OrgSyncInternals = Object.freeze({
    mapIdentities, diffRecord, classifyDiffs, detectNameClash, findInboundRefs,
    planRename, planPersonMove, makeRoleId, stepKey, CHAIN_END_VALUE,
  });
})();
