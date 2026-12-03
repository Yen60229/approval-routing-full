/**
 * core/06-route-engine.js 單元測試
 *
 * 測試策略：
 *   - 先 import 03（掛上 Engine.walkSegment / finalizeChain / buildChain），再 import 06
 *   - 各測試用 mockResolvedValue / mockImplementation 控制 ApiClient 行為
 *   - beforeEach vi.resetAllMocks() 清除上一筆
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ROLES_ROUTE_ALL,
  ROLES_TITLED_CHAIN,
  makeRouteConfig,
  makeRole,
} from './helpers/mock-roles.js';

await import('../core/03-chain-builder.js');
await import('../core/06-route-engine.js');

const {
  getRole,
  getAllRoles,
  getEntryRoleId,
  getGroupMembers,
  getRouteConfig,
  ensureFresh,
} = global.__mocks__;

const RE = () => window.ApprovalRouting.RouteEngine;

const EMP = '員工鏈段';
const FIX = '指定角色段';

const setupRoleMap = (roleMap) => {
  getRole.mockImplementation(async (id) => roleMap[id] ?? null);
  getAllRoles.mockResolvedValue(new Map(Object.entries(roleMap)));
};

const setupGroupMembers = (membersMap) =>
  getGroupMembers.mockImplementation(async (code) => membersMap[code] ?? []);

const names = (chain) => chain.map((s) => s.value.step_name.value);

beforeEach(() => {
  vi.resetAllMocks();
  ensureFresh.mockResolvedValue(undefined);
  setupGroupMembers({});
});

// ── fallback ────────────────────────────────────────────────────────────────

describe('fallback（查無路由設定）', () => {

  it('✅ getRouteConfig 回 null → 走現行 buildChain 全鏈', async () => {
    getRouteConfig.mockResolvedValue(null);
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    setupRoleMap(ROLES_TITLED_CHAIN);

    const { ok, chain, error } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(error).toBeNull();
    expect(chain).toHaveLength(4); // （職員本人不簽）課長→次長→部長→總經理
    expect(names(chain).at(-1)).toBe('總經理室_總經理');
  });

  it('✅ 路由設定的 route_steps 為空 → ok=false', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({ formAppId: 1001, steps: [] }));

    const { ok, error } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('沒有任何關卡');
  });

});

// ── 員工鏈段 ────────────────────────────────────────────────────────────────

describe('員工鏈段', () => {

  beforeEach(() => setupRoleMap(ROLES_ROUTE_ALL));

  it('✅ stop_at_title_level：走到該職稱為止（含該關）', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '部長' }],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '研發部_次長', '研發部_部長']); // 職員本人不簽
  });

  it('✅ skip_title_levels：中間職稱照走但不列入簽核', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '部長', skipTitleLevels: ['次長'] }],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '研發部_部長']);
  });

  it('✅ 截止職稱不存在於鏈上：走到終點仍沒遇到 → ok=false 設定矛盾', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '董事長' }],
    }));

    const { ok, error } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('設定矛盾');
    expect(error).toContain('董事長');
  });

  it('✅ 申請人起點就是截止職稱（主管送自己的單）→ 個人段為空', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P4'); // 部長本人
    setupGroupMembers({ g_ga_head: ['head.ga'] });
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '部長' },
        { segmentType: FIX, roleId: 'ROLE_ACC' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p4', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['會計_經辦']); // 部長自己那關不簽
  });

  it('🔑 起點不是本人那一關 → ok=false（不會略過第 1 關而少簽一位上級）', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P2'); // 起點設成課長，申請人卻是職員 user.p1
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '部長' }],
    }));

    const { ok, error } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('研發課_課長');
    expect(error).toContain('不是本人所在的關卡');
  });

  it('✅ 只給起點、不給申請人（只看結構）→ 不檢查本人，照樣略過第 1 關', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '部長' }],
    }));

    const routeConfig = await getRouteConfig();
    const { ok, steps } = await RE().expandRouteSegments(routeConfig, { entryRoleId: 'ROLE_P1' });

    expect(ok).toBe(true);
    expect(steps.map((s) => s.role.role_name.value)).toEqual(['研發課_課長', '研發部_次長', '研發部_部長']);
  });

  it('✅ 員工未設定起點角色 → ok=false', async () => {
    getEntryRoleId.mockResolvedValue(null);
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '部長' }],
    }));

    const { ok, error } = await RE().buildChainForForm('nobody', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('未設定起點角色');
  });

});

// ── 個人段 + 職能段拼接 ─────────────────────────────────────────────────────

describe('個人段 + 職能段拼接', () => {

  beforeEach(() => setupRoleMap(ROLES_ROUTE_ALL));

  it('✅ 員工鏈段 → 兩個指定角色段：依序拼接', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    setupGroupMembers({ g_ga_head: ['head.ga'] });
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '課長' },
        { segmentType: FIX, roleId: 'ROLE_ACC' },
        { segmentType: FIX, roleId: 'ROLE_GAH' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '會計_經辦', '總務_部長']);
    expect(chain[0].value.step_no.value).toBe('1');
    expect(chain[2].value.step_no.value).toBe('3');
    expect(chain[2].value.expected_signers.value).toEqual([{ code: 'head.ga' }]); // 群組成員即時解析
  });

  it('✅ 純職能流程（完全沒有員工鏈段）：不查起點角色', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: FIX, roleId: 'ROLE_ACC' },
        { segmentType: FIX, roleId: 'ROLE_GA' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['會計_經辦', '總務_經辦']);
    expect(getEntryRoleId).not.toHaveBeenCalled();
  });

  it('✅ 子表格順序依 step_no，非陣列順序', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { stepNo: 2, segmentType: FIX, roleId: 'ROLE_GA' },
        { stepNo: 1, segmentType: FIX, roleId: 'ROLE_ACC' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['會計_經辦', '總務_經辦']);
  });

});

// ── 員工鏈段的續接（2026-09-01 修的兩個 bug）────────────────────────────────

describe('員工鏈段續接', () => {

  beforeEach(() => {
    setupRoleMap(ROLES_ROUTE_ALL);
    getEntryRoleId.mockResolvedValue('ROLE_P1');
  });

  it('✅ 員工鏈段 → 指定角色段 → 員工鏈段：第二段從前一段的下一關續走', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '課長' },
        { segmentType: FIX, roleId: 'ROLE_ACC' },
        { segmentType: EMP, stopAtTitleLevel: '部長' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual([
      '研發課_課長',                  // 第 1 段：（職員本人不簽）→ 課長（截止）
      '會計_經辦',                    // 第 2 段：職能關
      '研發部_次長', '研發部_部長',   // 第 3 段：從次長續走 → 部長（截止）
    ]);
  });

  it('🐛 續接段的第一關就命中截止職稱 → 必須保留（不是「申請人自己」）', async () => {
    // 第 1 段停在次長 → 續接游標＝部長；第 3 段截止職稱也是部長。
    // 修正前：walkSegment 把「第一關即截止」一律當成主管送自己的單而不 push，
    //         部長會無聲從鏈上消失，且沒有任何錯誤訊息。
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '次長' },
        { segmentType: FIX, roleId: 'ROLE_ACC' },
        { segmentType: EMP, stopAtTitleLevel: '部長' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual([
      '研發課_課長', '研發部_次長',
      '會計_經辦',
      '研發部_部長', // ← 修正前這一關會被吃掉
    ]);
  });

  it('🐛 前一個員工鏈段已走到終點，後面又接員工鏈段 → 明確報設定錯誤（非誤報循環）', async () => {
    // 修正前：personalCursor 是 null，被 `?? 起點` 併掉 → 回頭重走申請人的鏈
    //         → 撞上 visited → 報「偵測到循環：ROLE_P1 重複出現」，指向完全錯的方向。
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP },                          // 無截止職稱 → 走到 is_chain_end
        { segmentType: EMP, stopAtTitleLevel: '部長' },
      ],
    }));

    const { ok, error } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('已走到簽核鏈終點');
    expect(error).not.toContain('循環');
  });

  it('✅ 主管送自己的單：第一段仍適用「不簽自己」，續接段不受影響', async () => {
    getEntryRoleId.mockResolvedValue('ROLE_P3'); // 次長本人送單
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '次長' },  // 起點即截止 → 本段為空
        { segmentType: EMP, stopAtTitleLevel: '部長' },  // 續接：部長要簽
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p3', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發部_部長']);
  });

});

// ── 指定角色段的錯誤情境 ────────────────────────────────────────────────────

describe('指定角色段錯誤情境', () => {

  beforeEach(() => setupRoleMap(ROLES_ROUTE_ALL));

  it('✅ 指定角色不存在或未啟用 → ok=false', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: FIX, roleId: 'ROLE_NOPE' }],
    }));

    const { ok, error } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('ROLE_NOPE');
    expect(error).toContain('不存在或未啟用');
  });

  it('✅ 指定角色段沒填 role_id → ok=false', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: FIX, roleId: '' }],
    }));

    const { ok, error } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('未指定角色');
  });

  it('✅ 職能段角色沒有簽核者 → 複用 #2 空簽核者檢查擋下', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: FIX, roleId: 'ROLE_EMPTY' }],
    }));

    const { ok, error } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(false);
    expect(error).toContain('沒有任何簽核者');
  });

  it('🔑 指定角色段指到員工鏈段已經簽過的關卡 → 員工鏈那次不簽，留到指定的位置簽', async () => {
    // 同一個人簽兩次只留後面（Jimmy 決定）
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '次長' },
        { segmentType: FIX, roleId: 'ROLE_P2' }, // 課長，員工鏈段也有
        { segmentType: FIX, roleId: 'ROLE_ACC' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發部_次長', '研發課_課長', '會計_經辦']);
    expect(chain.map((s) => s.value.step_no.value)).toEqual(['1', '2', '3']); // 編號重排
  });

  it('🔑 不同關卡同一個人（MIS 次長兼總務部主管）→ 只留後面那一關', async () => {
    setupRoleMap({
      ...ROLES_ROUTE_ALL,
      ROLE_GAM: makeRole({ roleId: 'ROLE_GAM', roleName: '總務部主管', isChainEnd: true, holderType: '指定群組', holderGroup: 'g_ga_mgr' }),
    });
    setupGroupMembers({ g_ga_mgr: ['user.p3'] }); // 研發部_次長（user.p3）兼總務部主管
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '部長', skipTitleLevels: ['部長'] },
        { segmentType: FIX, roleId: 'ROLE_GA' },
        { segmentType: FIX, roleId: 'ROLE_GAM' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '總務_經辦', '總務部主管']);
  });

  it('✅ 群組只有部分重疊 → 兩關都留（拿掉會讓其他人那一關沒人簽）', async () => {
    setupRoleMap({
      ...ROLES_ROUTE_ALL,
      ROLE_GAM: makeRole({ roleId: 'ROLE_GAM', roleName: '總務部主管', isChainEnd: true, holderType: '指定群組', holderGroup: 'g_ga_mgr' }),
    });
    setupGroupMembers({ g_ga_mgr: ['user.p3', 'user.other'] });
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '次長' },
        { segmentType: FIX, roleId: 'ROLE_GAM' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    // 研發部_次長（user.p3）全在總務部主管群組裡 → 不簽；總務部主管群組還有別人 → 留
    expect(names(chain)).toEqual(['研發課_課長', '總務部主管']);
  });

  it('✅ 同名不同筆、簽核者不同 → 不是同一個人，兩關都簽', async () => {
    setupRoleMap({
      ...ROLES_ROUTE_ALL,
      ROLE_P2B: makeRole({ roleId: 'ROLE_P2B', roleName: '研發課_課長', titleLevel: '課長', nextRoleId: 'ROLE_P3', holderType: '指定個人', holderUser: 'user.p2b' }),
    });
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '課長' },
        { segmentType: FIX, roleId: 'ROLE_P2B' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '研發課_課長']);
  });

  it('🔑 簽到某職稱的前一關，再指定該職稱 → 要簽（走到但沒簽的不算簽過）', async () => {
    // 交際費：員工鏈簽到總務部長的前一關，中間接總務課長，最後再指定總務部長
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '部長', skipTitleLevels: ['部長'] },
        { segmentType: FIX, roleId: 'ROLE_ACC' },
        { segmentType: FIX, roleId: 'ROLE_P4' },   // 部長：員工鏈走到但沒簽
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '研發部_次長', '會計_經辦', '研發部_部長']);
  });

  it('🔑 指定角色就是申請人本人那一關 → 略過，不自己簽自己', async () => {
    // 例：總務課長自己送交際費，路由又指定總務課長
    getEntryRoleId.mockResolvedValue('ROLE_P2'); // 課長本人
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '次長' },
        { segmentType: FIX, roleId: 'ROLE_P2' },
        { segmentType: FIX, roleId: 'ROLE_ACC' },
      ],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p2', 1001);

    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發部_次長', '會計_經辦']);
  });

});

// ── step_signing_mode 覆寫 ──────────────────────────────────────────────────

describe('step_signing_mode 覆寫', () => {

  beforeEach(() => setupRoleMap(ROLES_ROUTE_ALL));

  it('✅ 指定角色段可覆寫為「全員會簽」', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: FIX, roleId: 'ROLE_ACC', stepSigningMode: '全員會簽' }],
    }));

    const { ok, chain } = await RE().buildChainForForm('emp', 1001);

    expect(ok).toBe(true);
    expect(chain[0].value.signing_mode.value).toBe('全員會簽'); // 角色表原值是「任一人簽」
  });

  it('✅ 空值（沿用角色表）：不覆寫，用角色表快照', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: FIX, roleId: 'ROLE_ACC', stepSigningMode: '' }],
    }));

    const { chain } = await RE().buildChainForForm('emp', 1001);

    expect(chain[0].value.signing_mode.value).toBe('任一人簽');
  });

  it('✅ 員工鏈段也可以指定「全員會簽」，該關停在「會簽中」狀態', async () => {
    // 舊的編號模型擋下這種設定（位置浮動、生不出對應的 ALL 狀態）。
    // 固定狀態模型下會簽關卡一律停在專屬的「會簽中」，放在鏈的哪裡都行。
    getEntryRoleId.mockResolvedValue('ROLE_P1');
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '課長', stepSigningMode: '全員會簽' }],
    }));

    const { ok, chain } = await RE().buildChainForForm('user.p1', 1001);

    expect(ok).toBe(true);
    expect(chain.every((s) => s.value.signing_mode.value === '全員會簽')).toBe(true);
    expect(chain.every((s) => s.value.step_state.value === '會簽中')).toBe(true);
  });

});

// ── 指定角色段的關卡狀態（step_state）──────────────────────────────────────

describe('指定角色段的關卡狀態', () => {

  beforeEach(() => setupRoleMap(ROLES_ROUTE_ALL));

  const stateOf = async (step) => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({ formAppId: 1001, steps: [step] }));
    const { ok, chain } = await RE().buildChainForForm('emp', 1001);
    expect(ok).toBe(true);
    return chain[0].value.step_state.value;
  };

  it('🔑 選「經辦人確認中」→ 停在經辦人確認中', async () => {
    expect(await stateOf({ segmentType: FIX, roleId: 'ROLE_ACC', stepState: '經辦人確認中' }))
      .toBe('經辦人確認中');
  });

  it('🔑 選「簽核中」→ 停在簽核中（指定的部長、主管）', async () => {
    expect(await stateOf({ segmentType: FIX, roleId: 'ROLE_ACC', stepState: '簽核中' })).toBe('簽核中');
  });

  it('✅ 沒選、或 736 還沒加這個欄位 → 簽核中', async () => {
    expect(await stateOf({ segmentType: FIX, roleId: 'ROLE_ACC', stepState: '' })).toBe('簽核中');
    expect(await stateOf({ segmentType: FIX, roleId: 'ROLE_ACC' })).toBe('簽核中');
  });

  it('✅ 全員會簽優先：選了經辦人確認中也停在會簽中', async () => {
    expect(await stateOf({
      segmentType: FIX, roleId: 'ROLE_ACC', stepState: '經辦人確認中', stepSigningMode: '全員會簽',
    })).toBe('會簽中');
  });

});

// ── 關卡條件（step_condition）────────────────────────────────────────────────

describe('關卡條件', () => {

  beforeEach(() => {
    setupRoleMap(ROLES_ROUTE_ALL);
    setupGroupMembers({ g_ga_head: ['head.ga'] });
    getEntryRoleId.mockResolvedValue('ROLE_P1');
  });

  /** 交際費：簽到次長 → 會計經辦，金額 > 100000 才加總經理（這裡用總務部長代替） */
  const route = (cond) => makeRouteConfig({
    formAppId: 1001,
    steps: [
      { segmentType: EMP, stopAtTitleLevel: '次長' },
      { segmentType: FIX, roleId: 'ROLE_ACC' },
      { segmentType: FIX, roleId: 'ROLE_GAH', stepCondition: cond },
    ],
  });
  const amount = (v, type = 'NUMBER') => ({ 預定使用金額: { type, value: v } });
  const build = (record, cond = '預定使用金額 > 100000') => {
    getRouteConfig.mockResolvedValue(route(cond));
    return RE().buildChainForForm('user.p1', 1001, { record });
  };

  it('🔑 金額 > 100000 → 加那一關', async () => {
    const { ok, chain } = await build(amount('100001'));
    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '研發部_次長', '會計_經辦', '總務_部長']);
  });

  it('🔑 金額剛好 100000 → 不加（> 不含等於）', async () => {
    const { ok, chain } = await build(amount('100000'));
    expect(ok).toBe(true);
    expect(names(chain)).toEqual(['研發課_課長', '研發部_次長', '會計_經辦']);
  });

  it('🔑 金額沒填 → ok=false，擋下存檔，不猜', async () => {
    const { ok, error } = await build(amount(''));
    expect(ok).toBe(false);
    expect(error).toContain('「預定使用金額」沒有填');
  });

  it('✅ 申請單上沒有這個欄位 → ok=false', async () => {
    const { ok, error } = await build({ 其他欄位: { type: 'NUMBER', value: '1' } });
    expect(ok).toBe(false);
    expect(error).toContain('找不到');
  });

  it('✅ 沒帶 record → ok=false（不會當成不符合而少簽）', async () => {
    const { ok, error } = await build(undefined);
    expect(ok).toBe(false);
    expect(error).toContain('第 3 段');
  });

  it('✅ 沒設條件的段不需要 record', async () => {
    const { ok, chain } = await build(undefined, '');
    expect(ok).toBe(true);
    expect(chain).toHaveLength(4);
  });

  it('✅ 計算欄位、帶千分位的條件值也能比', async () => {
    const { ok, chain } = await build(amount('150000', 'CALC'), '預定使用金額 >= 100,000');
    expect(ok).toBe(true);
    expect(chain).toHaveLength(4);
  });

  it('✅ 欄位值不是數字 → ok=false', async () => {
    const { ok, error } = await build(amount('十萬', 'SINGLE_LINE_TEXT'));
    expect(ok).toBe(false);
    expect(error).toContain('不是數字');
  });

  it('✅ 多行條件＝全部成立才簽；= 比對下拉文字', async () => {
    const rec = { ...amount('200000'), 類別: { type: 'DROP_DOWN', value: '國外' } };
    const twoLines = (second) => ['預定使用金額 > 100000', second].join('\n');
    expect((await build(rec, twoLines('類別 = 國外'))).chain).toHaveLength(4);
    expect((await build(rec, twoLines('類別 = "國內"'))).chain).toHaveLength(3);
  });

  it('✅ 核取方塊：= 是有勾這個選項，!= 是沒勾', async () => {
    const rec = { ...amount('1'), 選項: { type: 'CHECK_BOX', value: ['A', 'B'] } };
    expect((await build(rec, '選項 = B')).chain).toHaveLength(4);
    expect((await build(rec, '選項 != B')).chain).toHaveLength(3);
  });

  it('✅ 條件格式錯 → ok=false，錯誤訊息帶段號', async () => {
    const { ok, error } = await build(amount('1'), '預定使用金額 大於 100000');
    expect(ok).toBe(false);
    expect(error).toContain('第 3 段');
    expect(error).toContain('看不懂');
  });

  it('✅ 員工鏈段也能設條件：小額簽到課長、大額簽到部長', async () => {
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [
        { segmentType: EMP, stopAtTitleLevel: '課長', stepCondition: '預定使用金額 <= 50000' },
        { segmentType: EMP, stopAtTitleLevel: '部長', stepCondition: '預定使用金額 > 50000' },
      ],
    }));
    const small = await RE().buildChainForForm('user.p1', 1001, { record: amount('30000') });
    const big = await RE().buildChainForForm('user.p1', 1001, { record: amount('80000') });
    expect(names(small.chain)).toEqual(['研發課_課長']);
    expect(names(big.chain)).toEqual(['研發課_課長', '研發部_次長', '研發部_部長']);
  });

  it('✅ parseCondition：> 後面不是數字 → 錯', () => {
    expect(RE().parseCondition('預定使用金額 > abc').ok).toBe(false);
    expect(RE().parseCondition('').conds).toEqual([]);
  });

});

// ── forceFresh ──────────────────────────────────────────────────────────────

describe('forceFresh', () => {

  beforeEach(() => {
    setupRoleMap(ROLES_ROUTE_ALL);
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: FIX, roleId: 'ROLE_ACC' }],
    }));
  });

  it('✅ forceFresh=true → 呼叫 ensureFresh()', async () => {
    await RE().buildChainForForm('emp', 1001, { forceFresh: true });
    expect(ensureFresh).toHaveBeenCalledTimes(1);
  });

  it('✅ 預設不呼叫 ensureFresh()', async () => {
    await RE().buildChainForForm('emp', 1001);
    expect(ensureFresh).not.toHaveBeenCalled();
  });

});

// ── buildChainForFormCurrentUser ────────────────────────────────────────────

describe('buildChainForFormCurrentUser()', () => {

  it('✅ 以 kintone.getLoginUser().code 作為申請人', async () => {
    kintone.getLoginUser.mockReturnValue({ code: 'login.user' });
    setupRoleMap(ROLES_ROUTE_ALL);
    getRouteConfig.mockResolvedValue(makeRouteConfig({
      formAppId: 1001,
      steps: [{ segmentType: EMP, stopAtTitleLevel: '課長' }],
    }));
    getEntryRoleId.mockResolvedValue('ROLE_P1');

    await RE().buildChainForFormCurrentUser(1001);

    expect(getEntryRoleId).toHaveBeenCalledWith('login.user');
  });

});
