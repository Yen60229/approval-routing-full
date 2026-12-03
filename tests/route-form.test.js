/**
 * apps/form-route/01-route-form.js 的純函式測試（validateRouteSteps）
 *
 * DOM 掛載（RolePicker、淡化、observer）不在此範圍，只測 submit 驗證邏輯。
 */
import { describe, it, expect } from 'vitest';

await import('../core/03-chain-builder.js');
await import('../core/06-route-engine.js'); // parseCondition
await import('../apps/form-route/01-route-form.js');

const { validateRouteSteps, checkConditionFields } = window.ApprovalRouting.RouteFormInternals;

const EMP = '員工鏈段';
const FIX = '指定角色段';

const row = ({ seg = '', roleId = '', stopAt = '', skip = [], mode = '', stepNo = '', state = '', cond } = {}) => ({
  value: {
    step_no:             { value: stepNo },
    segment_type:        { value: seg },
    role_id:             { value: roleId },
    stop_at_title_level: { value: stopAt },
    skip_title_levels:   { value: skip },
    step_signing_mode:   { value: mode },
    step_state:          { value: state },
    ...(cond !== undefined ? { step_condition: { value: cond } } : {}),
  },
});

const KNOWN = new Set(['ROLE_ACC', 'ROLE_GA']);

describe('validateRouteSteps', () => {

  it('✅ 空子表格 → 要求至少一列', () => {
    expect(validateRouteSteps([], KNOWN)).toEqual(['「路由關卡」至少要有一列。']);
    expect(validateRouteSteps(null, KNOWN)[0]).toContain('至少要有一列');
  });

  it('✅ 乾淨的員工鏈段（有截止＋跳關）→ 無錯', () => {
    expect(validateRouteSteps([row({ seg: EMP, stopAt: '部長', skip: ['次長'] })], KNOWN)).toEqual([]);
  });

  it('✅ 員工鏈段無截止職稱也合法（走到終點）', () => {
    expect(validateRouteSteps([row({ seg: EMP })], KNOWN)).toEqual([]);
  });

  it('✅ 員工鏈段填了指定角色 → 錯', () => {
    const e = validateRouteSteps([row({ seg: EMP, roleId: 'ROLE_ACC' })], KNOWN);
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('員工鏈段不需要「指定角色」');
  });

  it('✅ 員工鏈段也可以選「全員會簽」（會簽關卡停在專屬的「會簽中」狀態，與位置無關）', () => {
    expect(validateRouteSteps([row({ seg: EMP, mode: '全員會簽' })], KNOWN)).toEqual([]);
  });

  it('✅ 員工鏈段「任一人簽」可以', () => {
    expect(validateRouteSteps([row({ seg: EMP, mode: '任一人簽' })], KNOWN)).toEqual([]);
  });

  it('🔒 員工鏈段選「經辦人確認中」→ 錯（員工鏈段是主管簽核）', () => {
    const e = validateRouteSteps([row({ seg: EMP, state: '經辦人確認中' })], KNOWN);
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('關卡狀態');
  });

  it('✅ 指定角色段兩種關卡狀態都可以', () => {
    expect(validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_ACC', state: '經辦人確認中' })], KNOWN)).toEqual([]);
    expect(validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_ACC', state: '簽核中' })], KNOWN)).toEqual([]);
  });

  it('✅ 乾淨的指定角色段（角色存在）→ 無錯', () => {
    expect(validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_ACC' })], KNOWN)).toEqual([]);
  });

  it('✅ 指定角色段沒選角色 → 錯', () => {
    const e = validateRouteSteps([row({ seg: FIX })], KNOWN);
    expect(e[0]).toContain('必須選一個角色');
  });

  it('✅ 指定角色段選了不存在的角色 → 錯', () => {
    const e = validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_GHOST' })], KNOWN);
    expect(e[0]).toContain('找不到啟用中的角色（ROLE_GHOST）');
  });

  it('✅ known 為 null 時略過存在性檢查', () => {
    expect(validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_WHATEVER' })], null)).toEqual([]);
  });

  it('✅ 指定角色段填了截止職稱 / 跳過職稱 → 各一錯', () => {
    const e = validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_ACC', stopAt: '部長', skip: ['次長'] })], KNOWN);
    expect(e).toHaveLength(2);
    expect(e.join()).toContain('不需要「簽到職稱為止」');
    expect(e.join()).toContain('不需要「跳過的職稱」');
  });

  it('✅ 沒選段類型 → 錯', () => {
    const e = validateRouteSteps([row({ roleId: '' })], KNOWN);
    expect(e[0]).toContain('請選擇「段類型」');
  });

  it('✅ 多列：錯誤訊息帶「第 N 列」前綴', () => {
    const e = validateRouteSteps([
      row({ seg: EMP }),                          // ok
      row({ seg: FIX }),                          // 第 2 列：沒選角色
      row({ seg: EMP, roleId: 'ROLE_ACC' }),      // 第 3 列：不該有角色
    ], KNOWN);
    expect(e).toHaveLength(2);
    expect(e[0]).toContain('第 2 列');
    expect(e[1]).toContain('第 3 列');
  });

  it('🔑 截止職稱同時出現在跳過清單 → 錯（那一關會被跳過、等於沒簽）', () => {
    // 實測踩到的：stop=部長 且 skip=[部長]，引擎走到部長就停但不 push，
    // 結果鏈停在次長、部長根本沒簽，畫面上完全看不出來
    const e = validateRouteSteps([row({ seg: EMP, stopAt: '部長', skip: ['部長'] })], KNOWN);
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('都指定了「部長」');
  });

  it('✅ 截止職稱也在跳過清單，但後面接指定角色段 → 合法（簽到該職稱的前一關）', () => {
    // 交際費：簽到總務部長的前一關（課長／次長／部長…因人而異），再指定總務課長、總務部長
    const e = validateRouteSteps([
      row({ seg: EMP, stopAt: '部長', skip: ['部長'] }),
      row({ seg: FIX, roleId: 'ROLE_GA' }),
    ], KNOWN);
    expect(e).toEqual([]);
  });

  it('✅ 截止職稱也在跳過清單，後面只接員工鏈段 → 照樣擋', () => {
    const e = validateRouteSteps([
      row({ seg: EMP, stopAt: '部長', skip: ['部長'] }),
      row({ seg: EMP, stopAt: '總經理' }),
    ], KNOWN);
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('前一關');
  });

  it('✅ 跳過清單只含中間職稱 → 合法', () => {
    expect(validateRouteSteps([row({ seg: EMP, stopAt: '部長', skip: ['次長'] })], KNOWN)).toEqual([]);
  });

  // ── step_no：順序決定段的接續關係，排錯等於鏈錯 ───────────────────────────

  it('✅ step_no 全部留空 → 合法（以畫面列順序為準）', () => {
    expect(validateRouteSteps([row({ seg: EMP }), row({ seg: FIX, roleId: 'ROLE_ACC' })], KNOWN)).toEqual([]);
  });

  it('✅ step_no 全部填好且不重複 → 合法', () => {
    expect(validateRouteSteps([
      row({ stepNo: '1', seg: EMP }),
      row({ stepNo: '2', seg: FIX, roleId: 'ROLE_ACC' }),
    ], KNOWN)).toEqual([]);
  });

  it('✅ step_no 混填（有的填有的空）→ 錯：留空的會被當 0 竄到最前面', () => {
    const e = validateRouteSteps([
      row({ stepNo: '1', seg: EMP }),
      row({ seg: FIX, roleId: 'ROLE_ACC' }),
    ], KNOWN);
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('請全部填寫，或全部留空');
  });

  it('✅ step_no 重複 → 錯：關卡先後不確定', () => {
    const e = validateRouteSteps([
      row({ stepNo: '2', seg: EMP }),
      row({ stepNo: '2', seg: FIX, roleId: 'ROLE_ACC' }),
    ], KNOWN);
    expect(e).toHaveLength(1);
    expect(e[0]).toContain('有重複值（2）');
  });

  it('✅ step_no 不必連號，只要不重複（1、5、9 合法）', () => {
    expect(validateRouteSteps([
      row({ stepNo: '1', seg: EMP }),
      row({ stepNo: '5', seg: FIX, roleId: 'ROLE_ACC' }),
      row({ stepNo: '9', seg: FIX, roleId: 'ROLE_GA' }),
    ], KNOWN)).toEqual([]);
  });

});

describe('關卡條件', () => {
  const GM = (cond) => row({ seg: FIX, roleId: 'ROLE_GA', cond });

  it('格式正確 → 通過', () => {
    expect(validateRouteSteps([GM('預定使用金額 > 100000')], KNOWN)).toEqual([]);
  });

  it('沒填條件、還沒加欄位 → 通過', () => {
    expect(validateRouteSteps([GM(''), row({ seg: FIX, roleId: 'ROLE_ACC' })], KNOWN)).toEqual([]);
  });

  it('格式看不懂 → 擋，標出第幾列', () => {
    const errs = validateRouteSteps([row({ seg: FIX, roleId: 'ROLE_ACC' }), GM('金額大於十萬')], KNOWN);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/^第 2 列：/);
    expect(errs[0]).toContain('看不懂');
  });

  it('> 後面不是數字 → 擋', () => {
    const errs = validateRouteSteps([GM('預定使用金額 > 十萬')], KNOWN);
    expect(errs[0]).toContain('要是數字');
  });

  describe('checkConditionFields（對照申請 App 欄位）', () => {
    const PROPS = {
      預定使用金額: { type: 'NUMBER' },
      合計: { type: 'CALC' },
      費用類別: { type: 'DROP_DOWN' },
    };

    it('數值、計算欄位比大小 → 通過', () => {
      expect(checkConditionFields([GM('預定使用金額 > 100000'), GM('合計 >= 5')], PROPS)).toEqual([]);
    });

    it('欄位不存在 → 擋', () => {
      const errs = checkConditionFields([GM('金額 > 100000')], PROPS);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain('找不到');
    });

    it('下拉欄位比大小 → 擋；用 = 比對 → 通過', () => {
      expect(checkConditionFields([GM('費用類別 > 1')], PROPS)[0]).toContain('不能用 > 比大小');
      expect(checkConditionFields([GM('費用類別 = 交際費')], PROPS)).toEqual([]);
    });

    it('格式錯、沒條件的列略過（格式錯由 validateRouteSteps 報）', () => {
      expect(checkConditionFields([GM('亂寫'), GM(''), row({ seg: EMP })], PROPS)).toEqual([]);
    });
  });
});
