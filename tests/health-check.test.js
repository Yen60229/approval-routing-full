/**
 * tools/01-health-check.js 的純函式單元測試
 *
 * 只測「沒有人會用到的關卡」判斷（findOrphans），畫面與 API 不在此範圍。
 */
import { describe, it, expect } from 'vitest';

await import('../core/09-tool-registry.js');
await import('../tools/01-health-check.js');

const Internals = () => window.ApprovalRouting.HealthCheckInternals;

/** 組一筆 685 記錄（只放 findOrphans 會讀的欄位） */
const mkRole = (recordId, roleId, roleName, nextRoleId = '') => [roleId, {
  $id:          { value: recordId },
  role_id:      { value: roleId },
  role_name:    { value: roleName },
  next_role_id: { value: nextRoleId },
}];

const idsOf = (rows) => rows.map((r) => r.roleId).sort();

describe('findOrphans', () => {
  it('同名記錄只有一筆被當起點時，整組都不列（一般員工一人一筆）', () => {
    const roleMap = new Map([
      mkRole('1', 'R1', '甲課_一般員工', 'R9'),
      mkRole('2', 'R2', '甲課_一般員工', 'R9'),
      mkRole('3', 'R3', '甲課_一般員工', 'R9'),
      mkRole('9', 'R9', '甲課_課長'),
    ]);
    expect(Internals().findOrphans(roleMap, new Set(['R1']))).toEqual([]);
  });

  it('同名記錄只有一筆被指成下一關時，整組都不列', () => {
    const roleMap = new Map([
      mkRole('1', 'R1', '甲課_一般員工', 'R8'),
      mkRole('8', 'R8', '甲課_課長'),
      mkRole('9', 'R9', '甲課_課長'),
    ]);
    expect(idsOf(Internals().findOrphans(roleMap, new Set(['R1'])))).toEqual([]);
  });

  it('整組都沒有人用到時，每筆記錄各列一列', () => {
    const roleMap = new Map([
      mkRole('1', 'R1', '甲課_一般員工'),
      mkRole('5', 'R5', '乙課_一般員工'),
      mkRole('6', 'R6', '乙課_一般員工'),
    ]);
    expect(idsOf(Internals().findOrphans(roleMap, new Set(['R1'])))).toEqual(['R5', 'R6']);
  });

  it('沒有關卡名稱的記錄各自以代碼判斷，不會互相算成同一組', () => {
    const roleMap = new Map([
      mkRole('1', 'R1', ''),
      mkRole('2', 'R2', ''),
    ]);
    expect(idsOf(Internals().findOrphans(roleMap, new Set(['R1'])))).toEqual(['R2']);
  });
});
