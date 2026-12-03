/**
 * core/10-ui-theme.js 的單元測試
 *
 * 顏色好不好看不測，只測「樣式有沒有放進頁面、不會重複放、選單四組都有配色」。
 * 少了任何一組，那組選單按鈕就會變成沒有底色的白鈕，HR 會以為按鈕壞了。
 */
import { describe, it, expect } from 'vitest';

await import('../core/10-ui-theme.js');
await import('../core/09-tool-registry.js');

const UI = () => window.ApprovalRouting.UI;

describe('ui-theme', () => {
  it('載入當下就把共用樣式放進 <head>', () => {
    const style = document.getElementById(UI().STYLE_ID);
    expect(style).not.toBeNull();
    expect(style.parentElement).toBe(document.head);
    expect(style.textContent).toContain('.ar-btn--primary');
    expect(style.textContent).toContain('.swal2-container .swal2-styled.swal2-confirm');
  });

  it('重複呼叫 ensureStyle 不會疊出第二份', () => {
    UI().ensureStyle();
    UI().ensureStyle();
    expect(document.querySelectorAll(`#${UI().STYLE_ID}`)).toHaveLength(1);
  });

  it('工具選單的每個分組都有配色', () => {
    const keys = window.ApprovalRouting.ToolRegistry.GROUPS.map((g) => g.key);
    const css = document.getElementById(UI().STYLE_ID).textContent;
    keys.forEach((key) => {
      expect(UI().GROUP_TONES[key]).toBeDefined();
      expect(css).toContain(`.ar-menu-btn[data-group="${key}"]`);
    });
  });

  it('色票不能被改掉（凍結）', () => {
    expect(Object.isFrozen(UI().COLORS)).toBe(true);
    expect(Object.isFrozen(UI().GROUP_TONES.inspect)).toBe(true);
  });
});
