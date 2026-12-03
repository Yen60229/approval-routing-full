/**
 * core/03-chain-builder.js 單元測試
 *
 * 測試策略：
 *   - setup.js 已建立 ApiClient mock 函式物件
 *   - 此檔 import chain-builder IIFE → IIFE 執行、解構 mock 函式、掛上 Engine
 *   - 各測試透過 mockResolvedValue / mockImplementation 控制 ApiClient 行為
 *   - beforeEach 用 vi.resetAllMocks() 清除上一筆測試的實作與呼叫記錄
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ROLES_3_STEPS,
  ROLES_CIRCULAR,
  ROLES_BROKEN,
  ROLES_EMPTY_HOLDER,
  ROLES_MIXED_SIGNING,
  makeRole,
  withOwnRole,
} from './helpers/mock-roles.js';

// 載入 IIFE（執行後掛上 window.ApprovalRouting.Engine）
await import('../core/03-chain-builder.js');

const {
  getRole,
  getAllRoles,
  getEntryRoleId,
  getGroupMembers,
  ensureFresh,
} = global.__mocks__;

const Engine = () => window.ApprovalRouting.Engine;

// ─── 共用 mock 設定 ─────────────────────────────────────────────────────────

/** 設定 getRole 依照角色字典回傳 */
const setupRoleMap = (roleMap) => {
  getRole.mockImplementation(async (id) => roleMap[id] ?? null);
  getAllRoles.mockResolvedValue(new Map(Object.entries(roleMap)));
};

/** ROLES_3_STEPS 前面加上 yamada.taro 本人那一關，第 1 個簽核者是研發課課長 */
const ROLES_3_STEPS_YAMADA = withOwnRole(ROLES_3_STEPS, 'ROLE_001', 'yamada.taro');

/** 設定群組成員 */
const setupGroupMembers = (membersMap) => {
  getGroupMembers.mockImplementation(async (groupCode) =>
    membersMap[groupCode] ?? []
  );
};

// ─── 測試 ───────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.resetAllMocks();
  ensureFresh.mockResolvedValue(undefined);
});

// ── buildChain ──────────────────────────────────────────────────────────────

describe('buildChain()', () => {

  it('✅ 正常 3 關鏈：回傳 ok=true + 正確 chain 長度與內容', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(ROLES_3_STEPS_YAMADA);
    setupGroupMembers({
      'g_rd_section': ['chen.wei'],
      'g_ceo':        ['wang.ceo'],
    });

    const { ok, chain, error } = await Engine().buildChain('yamada.taro');

    expect(ok).toBe(true);
    expect(error).toBeNull();
    expect(chain).toHaveLength(3);

    // 第 1 關
    expect(chain[0].value.step_no.value).toBe('1');
    expect(chain[0].value.step_name.value).toBe('研發課課長');
    expect(chain[0].value.expected_signers.value).toEqual([{ code: 'chen.wei' }]);

    // 第 2 關（個人 holder）
    expect(chain[1].value.step_name.value).toBe('研發部部長');
    expect(chain[1].value.expected_signers.value).toEqual([{ code: 'lin.mingzhi' }]);

    // 第 3 關（終點）
    expect(chain[2].value.step_name.value).toBe('總經理');
    expect(chain[2].value.expected_signers.value).toEqual([{ code: 'wang.ceo' }]);

    // 每個欄位都要帶 type，只給 value 會被 kintone 判型別錯誤
    expect(chain[0].value.step_no).toEqual({ type: 'NUMBER', value: '1' });
    expect(chain[0].value.expected_signers.type).toBe('USER_SELECT');

    // 子表格格式確認：signed_by / signed_at 為空
    expect(chain[0].value.signed_by.value).toEqual([]);
    expect(chain[0].value.signed_at.value).toBeNull(); // 空的 DATETIME 是 null，不是空字串
  });

  it('✅ 員工未設定起點角色：回傳 ok=false + 明確錯誤訊息', async () => {
    getEntryRoleId.mockResolvedValue(null);

    const { ok, chain, error } = await Engine().buildChain('unknown.user');

    expect(ok).toBe(false);
    expect(chain).toHaveLength(0);
    expect(error).toContain('unknown.user');
    expect(error).toContain('未設定起點角色');
  });

  it('✅ 斷鏈（next_role_id 指向不存在角色）：回傳 ok=false', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_X');
    setupRoleMap(ROLES_BROKEN);  // ROLE_X → ROLE_GHOST（不存在）
    setupGroupMembers({});

    const { ok, error } = await Engine().buildChain('user.x');

    expect(ok).toBe(false);
    expect(error).toContain('ROLE_GHOST');
    expect(error).toContain('不存在或未啟用');
  });

  it('✅ 循環鏈偵測：A→B→A 時回傳 ok=false', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_A');
    setupRoleMap(ROLES_CIRCULAR);
    setupGroupMembers({});
    getGroupMembers.mockResolvedValue([]);

    const { ok, error } = await Engine().buildChain('user.a'); // ROLE_A 是 user.a 本人那一關

    expect(ok).toBe(false);
    expect(error).toContain('循環');
    expect(error).toContain('ROLE_A');
  });

  it('✅ forceFresh=true：應呼叫 ensureFresh()（角色＋起點兩個快取都要清）', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(ROLES_3_STEPS_YAMADA);
    setupGroupMembers({ 'g_rd_section': ['chen.wei'], 'g_ceo': ['wang.ceo'] });

    await Engine().buildChain('yamada.taro', { forceFresh: true });

    expect(ensureFresh).toHaveBeenCalledTimes(1);
  });

  it('✅ forceFresh 預設 false：不應呼叫 ensureFresh()', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(ROLES_3_STEPS_YAMADA);
    setupGroupMembers({ 'g_rd_section': ['chen.wei'], 'g_ceo': ['wang.ceo'] });

    await Engine().buildChain('yamada.taro');

    expect(ensureFresh).not.toHaveBeenCalled();
  });

  it('✅ holder 解析採 Promise.all 平行：getGroupMembers 應「同時」被呼叫', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(ROLES_3_STEPS_YAMADA);

    const callOrder = [];
    getGroupMembers.mockImplementation(async (code) => {
      callOrder.push({ code, time: Date.now() });
      await new Promise((r) => setTimeout(r, 10)); // 模擬 10ms 延遲
      return code === 'g_rd_section' ? ['chen.wei'] : ['wang.ceo'];
    });

    await Engine().buildChain('yamada.taro');

    // 兩次群組呼叫的時間差應 < 5ms（幾乎同時），而非串行的 10ms 以上
    expect(getGroupMembers).toHaveBeenCalledTimes(2);
    const timeDiff = Math.abs(callOrder[1].time - callOrder[0].time);
    expect(timeDiff).toBeLessThan(5);
  });

  it('✅ API 拋出例外時：回傳 ok=false + error.message', async () => {
    getEntryRoleId.mockRejectedValue(new Error('kintone API 連線逾時'));

    const { ok, error } = await Engine().buildChain('yamada.taro');

    expect(ok).toBe(false);
    expect(error).toContain('kintone API 連線逾時');
  });

  // ── docs/05 評估 #2：空簽核者不得放行 ──────────────────────────────────

  it('✅ 某一關沒有簽核者：ok=false，且錯誤訊息指出是第幾關、哪個角色', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(withOwnRole(ROLES_EMPTY_HOLDER, 'ROLE_E1', 'user.empty'));
    setupGroupMembers({});

    const { ok, chain, error } = await Engine().buildChain('user.empty');

    expect(ok).toBe(false);
    expect(chain).toHaveLength(0);
    expect(error).toContain('第 2 關');
    expect(error).toContain('第二關沒人');
  });

  it('✅ 空簽核者在群組角色時同樣擋下（群組成員被清空）', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(ROLES_3_STEPS_YAMADA);
    // 第 1 關的群組被 IT 清空成員，第 3 關正常
    setupGroupMembers({ 'g_rd_section': [], 'g_ceo': ['wang.ceo'] });

    const { ok, error } = await Engine().buildChain('yamada.taro');

    expect(ok).toBe(false);
    expect(error).toContain('第 1 關');
    expect(error).toContain('研發課課長');
  });

  // ── docs/05 評估 #3：signing_mode 快照 ────────────────────────────────

  it('✅ 子表格逐關帶入 signing_mode 快照，不是統一寫死', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(withOwnRole(ROLES_MIXED_SIGNING, 'ROLE_M1', 'user.mixed'));
    setupGroupMembers({});

    const { ok, chain } = await Engine().buildChain('user.mixed');

    expect(ok).toBe(true);
    expect(chain[0].value.signing_mode.value).toBe('任一人簽');
    expect(chain[1].value.signing_mode.value).toBe('全員會簽');
  });

});

// ── 起點段的第 1 關（申請人本人那一關）──────────────────────────────────────

describe('起點段的第 1 關（申請人本人那一關）', () => {

  /** 本人那一關有兩筆同名記錄：一筆掛同事、一筆掛申請人（同名即同一關） */
  const ROLES_SAME_NAME = {
    ...ROLES_3_STEPS,
    ROLE_S1: makeRole({ roleId: 'ROLE_S1', roleName: '研發課職員', nextRoleId: 'ROLE_001', holderType: '指定個人', holderUser: 'colleague' }),
    ROLE_S2: makeRole({ roleId: 'ROLE_S2', roleName: '研發課職員', nextRoleId: 'ROLE_001', holderType: '指定個人', holderUser: 'yamada.taro' }),
  };

  beforeEach(() => setupGroupMembers({ g_rd_section: ['chen.wei'], g_ceo: ['wang.ceo'] }));

  it('🔑 第 1 關是本人那一關，不簽：第 1 個簽核者是上一級', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_SELF');
    setupRoleMap(ROLES_3_STEPS_YAMADA);

    const { ok, chain } = await Engine().buildChain('yamada.taro');

    expect(ok).toBe(true);
    expect(chain.map((s) => s.value.step_name.value)).toEqual(['研發課課長', '研發部部長', '總經理']);
    expect(chain[0].value.step_no.value).toBe('1');
  });

  it('🐛 起點那筆掛的是同事、同名另一筆掛本人 → 視為本人那一關，同事不會變成第 1 關', async () => {
    // 修正前：起點記錄掛誰，第 1 關就是誰（實際資料 421 人中 206 人第 1 關是同關的同事）
    getEntryRoleId.mockResolvedValue('ROLE_S1');
    setupRoleMap(ROLES_SAME_NAME);

    const { ok, chain } = await Engine().buildChain('yamada.taro');

    expect(ok).toBe(true);
    expect(chain[0].value.step_name.value).toBe('研發課課長');
    expect(chain.flatMap((s) => s.value.expected_signers.value.map((u) => u.code))).not.toContain('colleague');
  });

  it('✅ 本人那一關是群組：申請人在群組裡就算本人那一關', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_001'); // 研發課課長（群組）本人送單
    setupRoleMap(ROLES_3_STEPS);
    setupGroupMembers({ g_rd_section: ['chen.wei'], g_ceo: ['wang.ceo'] });

    const { ok, chain } = await Engine().buildChain('chen.wei');

    expect(ok).toBe(true);
    expect(chain.map((s) => s.value.step_name.value)).toEqual(['研發部部長', '總經理']);
  });

  it('🔑 起點不是本人那一關 → ok=false，不會無聲少簽一位上級', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_001'); // 起點設成課長，但申請人不在課長群組
    setupRoleMap(ROLES_3_STEPS);

    const { ok, chain, error } = await Engine().buildChain('yamada.taro');

    expect(ok).toBe(false);
    expect(chain).toHaveLength(0);
    expect(error).toContain('研發課課長');
    expect(error).toContain('不是本人所在的關卡');
  });

  it('✅ 個人型同名記錄有掛本人時，不查群組 API', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_S1');
    setupRoleMap(ROLES_SAME_NAME);
    getGroupMembers.mockClear();

    await Engine().checkEntryRole('ROLE_S1', 'yamada.taro');

    expect(getGroupMembers).not.toHaveBeenCalled();
  });

  it('✅ 本人就在終點（總經理送單）→ ok=true，沒有任何簽核關卡', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_003');
    setupRoleMap(ROLES_3_STEPS);

    const { ok, chain } = await Engine().buildChain('wang.ceo');

    expect(ok).toBe(true);
    expect(chain).toHaveLength(0);
  });

});

// ── validateChain ───────────────────────────────────────────────────────────

describe('validateChain()', () => {

  it('✅ 正常鏈：ok=true + 正確深度', async () => {
    setupRoleMap(ROLES_3_STEPS);

    const { ok, depth, error } = await Engine().validateChain('ROLE_001');

    expect(ok).toBe(true);
    expect(depth).toBe(3);
    expect(error).toBeNull();
  });

  it('✅ 循環鏈：ok=false + 錯誤訊息包含循環節點', async () => {
    setupRoleMap(ROLES_CIRCULAR);

    const { ok, error } = await Engine().validateChain('ROLE_A');

    expect(ok).toBe(false);
    expect(error).toContain('循環');
  });

  it('✅ 斷鏈：ok=false + 錯誤訊息包含不存在角色', async () => {
    setupRoleMap(ROLES_BROKEN);

    const { ok, error } = await Engine().validateChain('ROLE_X');

    expect(ok).toBe(false);
    expect(error).toContain('ROLE_GHOST');
  });

});

// ── buildChainForCurrentUser ────────────────────────────────────────────────

describe('buildChainForCurrentUser()', () => {

  it('✅ 應使用 kintone.getLoginUser().code 作為 employeeCode', async () => {
    kintone.getLoginUser.mockReturnValue({ code: 'login.user' });
    getEntryRoleId.mockResolvedValue(null); // 不需要完整鏈，只驗證 code 傳遞

    await Engine().buildChainForCurrentUser();

    expect(getEntryRoleId).toHaveBeenCalledWith('login.user');
  });

});
