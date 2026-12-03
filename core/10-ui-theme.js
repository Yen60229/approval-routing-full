/**
 * 共用畫面樣式：色票、按鈕、卡片、表格、標籤、分頁、提示框，以及 SweetAlert2 視窗的統一外觀
 *
 * 為什麼要這支：各工具、各 App 的畫面原本各寫各的顏色（盤點時超過 100 種色碼，
 * 光藍色就有五、六種），同一個意思在不同畫面長得不一樣，HR 很難一眼認出「這是錯誤」「這是主要按鈕」。
 * 這裡集中定義一次，各檔只要套 class（ar-btn、ar-card…）或取 UI.COLORS 的色票。
 *
 * 設計方向：參考 googlead.com.tw 的暖色系、膠囊按鈕、大圓角卡片；
 * kintone 是白底，所以邊框、表頭底色都比參考網站再深一點，靠「看得見的線」分區，不靠淡陰影。
 * 主色橘加深成 #D9480F，白字才看得清楚（原站 #F67C00 配白字對比只有約 2.6:1）。
 *
 * 【影響的欄位】
 *   - 無（只注入 CSS，不碰記錄）
 *
 * 【依賴】
 *   - 無。載入當下就把 <style id="ar-theme"> 放進 <head>，所以跟其他 core 的先後順序不影響；
 *     但要在 apps/*、tools/* 之前（core 一律先載，自動滿足）
 *   - SweetAlert2 的外觀覆寫只在有載這支的 App（685、686、736）生效；申請 App 不載這支
 *
 * 【變更履歷】
 *   2026-12-03  Jimmy/Claude  初版：色票、共用元件樣式、SweetAlert2 外觀
 *   2026-12-03  Jimmy/Claude  加上工具結果視窗用的報告區塊、簽核步驟（.ar-tl）、單選卡片、可搜尋下拉（core/07）樣式
 *   2026-12-03  Jimmy/Claude  加上語意色 CSS 變數（--ar-danger 等）、成功／超小按鈕、連結鈕、關閉鈕、工具報告視窗（.ar-tool-panel）樣式
 */
(() => {
  'use strict';

  const STYLE_ID = 'ar-theme';

  /** 色票。CSS 變數與這裡同一份，給還在拼 inline style 的地方取用 */
  const COLORS = Object.freeze({
    PRIMARY:        '#D9480F',   // 主要動作（白字對比約 4.3:1，搭配粗體 16px）
    PRIMARY_HOVER:  '#B83A0A',
    PRIMARY_SOFT:   '#FEF3EA',   // 主色淡底：選取中、滑過的列
    PRIMARY_LINE:   '#F5C6A5',

    INK:            '#1D1C1A',   // 標題
    TEXT:           '#262626',   // 內文
    TEXT_2:         '#57534E',   // 次要說明（白底對比約 7.5:1）
    TEXT_3:         '#78746D',   // 註腳、欄位提示

    LINE:           '#E2DED6',   // 一般框線
    LINE_STRONG:    '#C9C4BA',   // 輸入框、次要按鈕的框
    BG_SOFT:        '#F7F5F0',   // 卡片標題列、斑馬紋
    BG_BEIGE:       '#F3F1EC',   // 表頭、分頁底

    SUCCESS:        '#079537',  SUCCESS_TEXT: '#067647',  SUCCESS_BG: '#ECFDF3',  SUCCESS_LINE: '#ABEFC6',
    WARNING:        '#DC6803',  WARNING_TEXT: '#B54708',  WARNING_BG: '#FFFAEB',  WARNING_LINE: '#FEDF89',
    DANGER:         '#D92D20',  DANGER_TEXT:  '#B42318',  DANGER_BG:  '#FEF3F2',  DANGER_LINE:  '#FECDCA',
    INFO:           '#0637BE',  INFO_TEXT:    '#0637BE',  INFO_BG:    '#EEF4FF',  INFO_LINE:    '#C7D7FE',
  });

  /** 工具選單四個分組的色調（參考網站的標籤配色：淡底＋同色系框線＋深色字） */
  const GROUP_TONES = Object.freeze({
    inspect:  Object.freeze({ text: '#5B21B6', solid: '#7C3AED', bg: '#F5F0FF', line: '#C4B5FD' }),
    query:    Object.freeze({ text: '#1E3A8A', solid: '#2F49C2', bg: '#EFF3FF', line: '#AFC0F5' }),
    maintain: Object.freeze({ text: '#065F46', solid: '#0A8A43', bg: '#ECFDF3', line: '#8EDDB0' }),
    deploy:   Object.freeze({ text: '#8A4A06', solid: '#B45309', bg: '#FFF8E6', line: '#F5C26B' }),
  });

  const FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';
  const EASE = 'cubic-bezier(.22,1,.36,1)';

  const C = COLORS;
  const groupCss = Object.entries(GROUP_TONES).map(([key, t]) => `
    .ar-menu-btn[data-group="${key}"] { color:${t.text}; background:${t.bg}; border-color:${t.line}; }
    .ar-menu-btn[data-group="${key}"]:hover,
    .ar-menu-btn[data-group="${key}"][aria-expanded="true"] { color:#fff; background:${t.solid}; border-color:${t.solid}; }
    .ar-menu-panel[data-group="${key}"] .ar-menu-item:hover,
    .ar-menu-panel[data-group="${key}"] .ar-menu-item:focus-visible { background:${t.bg}; box-shadow: inset 4px 0 0 ${t.solid}; }
  `).join('');

  const CSS = `
    :root {
      --ar-primary:${C.PRIMARY}; --ar-primary-hover:${C.PRIMARY_HOVER};
      --ar-primary-soft:${C.PRIMARY_SOFT}; --ar-primary-line:${C.PRIMARY_LINE};
      --ar-ink:${C.INK}; --ar-text:${C.TEXT}; --ar-text-2:${C.TEXT_2}; --ar-text-3:${C.TEXT_3};
      --ar-line:${C.LINE}; --ar-line-strong:${C.LINE_STRONG};
      --ar-bg-soft:${C.BG_SOFT}; --ar-bg-beige:${C.BG_BEIGE};
      --ar-success:${C.SUCCESS}; --ar-success-text:${C.SUCCESS_TEXT}; --ar-success-bg:${C.SUCCESS_BG}; --ar-success-line:${C.SUCCESS_LINE};
      --ar-warning:${C.WARNING}; --ar-warning-text:${C.WARNING_TEXT}; --ar-warning-bg:${C.WARNING_BG}; --ar-warning-line:${C.WARNING_LINE};
      --ar-danger:${C.DANGER};   --ar-danger-text:${C.DANGER_TEXT};   --ar-danger-bg:${C.DANGER_BG};   --ar-danger-line:${C.DANGER_LINE};
      --ar-info:${C.INFO};       --ar-info-text:${C.INFO_TEXT};       --ar-info-bg:${C.INFO_BG};       --ar-info-line:${C.INFO_LINE};
      --ar-font:${FONT}; --ar-ease:${EASE};
      --ar-radius-pill:999px; --ar-radius-card:16px; --ar-radius:10px;
      --ar-shadow-card:0 1px 2px rgba(29,28,26,.06), 0 6px 20px rgba(29,28,26,.06);
      --ar-shadow-pop:0 4px 10px rgba(29,28,26,.08), 0 16px 36px rgba(29,28,26,.16);
      --ar-focus:0 0 0 3px rgba(217,72,15,.35);
    }

    /* 自訂區塊的基本字型：包在 .ar-ui 裡就不會吃到 kintone 預設的小字 */
    .ar-ui { font-family:var(--ar-font); color:var(--ar-text); font-size:15px; line-height:1.7; }

    /* ── 按鈕：膠囊形、粗體、至少 44px 高，35～55 歲使用者好點 ── */
    .ar-btn {
      display:inline-flex; align-items:center; justify-content:center; gap:6px;
      min-height:44px; padding:9px 22px; box-sizing:border-box;
      font-family:var(--ar-font); font-size:16px; font-weight:700; letter-spacing:.04em; line-height:1.3;
      border:1px solid transparent; border-radius:var(--ar-radius-pill); cursor:pointer;
      transition:background-color .3s var(--ar-ease), border-color .3s var(--ar-ease),
                 color .3s var(--ar-ease), box-shadow .3s var(--ar-ease), transform .3s var(--ar-ease);
      white-space:nowrap; text-decoration:none;
    }
    .ar-btn:focus-visible { outline:none; box-shadow:var(--ar-focus); }
    .ar-btn:disabled { opacity:.45; cursor:not-allowed; transform:none !important; box-shadow:none !important; }
    .ar-btn--sm { min-height:36px; padding:6px 16px; font-size:15px; }

    .ar-btn--primary { background:var(--ar-primary); color:#fff; }
    .ar-btn--primary:hover:not(:disabled) {
      background:var(--ar-primary-hover); transform:translateY(-1px);
      box-shadow:0 8px 20px rgba(217,72,15,.28);
    }
    .ar-btn--secondary { background:#fff; color:var(--ar-ink); border-color:var(--ar-line-strong); }
    .ar-btn--secondary:hover:not(:disabled) { border-color:var(--ar-primary); color:var(--ar-primary-hover); background:var(--ar-primary-soft); }
    .ar-btn--danger { background:${C.DANGER}; color:#fff; }
    .ar-btn--danger:hover:not(:disabled) { background:${C.DANGER_TEXT}; box-shadow:0 8px 20px rgba(217,45,32,.25); }
    .ar-btn--ghost { background:transparent; color:var(--ar-primary-hover); padding-left:12px; padding-right:12px; }
    .ar-btn--ghost:hover:not(:disabled) { background:var(--ar-primary-soft); }
    .ar-btn--success { background:${C.SUCCESS}; color:#fff; }
    .ar-btn--success:hover:not(:disabled) { background:${C.SUCCESS_TEXT}; box-shadow:0 8px 20px rgba(7,149,55,.25); }
    .ar-btn--xs { min-height:30px; padding:2px 12px; font-size:14px; letter-spacing:.02em; }
    /* 看起來像連結的小按鈕（展開名單之類） */
    .ar-linkbtn {
      padding:0; border:0; background:none; cursor:pointer; font-family:var(--ar-font); font-size:14px; font-weight:700;
      color:${C.INFO}; text-decoration:underline; text-underline-offset:2px;
    }
    .ar-linkbtn:hover { color:var(--ar-primary-hover); }
    /* 視窗右上角的關閉鈕：大一點的圓形，好點 */
    .ar-modal-close {
      display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto;
      width:40px; height:40px; padding:0; border:1px solid transparent; border-radius:50%;
      font-size:22px; line-height:1; color:var(--ar-text-2); background:transparent; cursor:pointer;
      transition:background-color .2s var(--ar-ease), color .2s var(--ar-ease);
    }
    .ar-modal-close:hover { background:var(--ar-bg-beige); color:var(--ar-ink); }
    .ar-modal-close:focus-visible { outline:none; box-shadow:var(--ar-focus); }

    /* ── 工具的全螢幕報告視窗（tools/05～11 自己畫的視窗）──
       這些視窗的表格、輸入框是 inline style 拼出來的，這裡用較高權重統一表頭與輸入框外觀 */
    .ar-tool-panel { font-family:var(--ar-font); color:var(--ar-text); line-height:1.6; }
    .ar-modal__title { margin:0; font-size:22px; font-weight:700; color:var(--ar-ink); letter-spacing:.03em; }
    .ar-tool-panel th {
      background-color:var(--ar-bg-beige) !important; color:var(--ar-ink) !important; font-weight:700;
      border-bottom:1px solid var(--ar-line-strong);
    }
    .ar-tool-panel input[type="text"], .ar-tool-panel input[type="search"], .ar-tool-panel select {
      box-sizing:border-box; height:40px !important; font-size:15px !important; border-radius:var(--ar-radius) !important; font-family:var(--ar-font);
    }
    .ar-tool-panel input[type="text"]:focus, .ar-tool-panel input[type="search"]:focus, .ar-tool-panel select:focus {
      outline:none; border-color:var(--ar-primary) !important; box-shadow:var(--ar-focus);
    }
    .ar-tool-panel input[type="checkbox"], .ar-tool-panel input[type="radio"] {
      accent-color:var(--ar-primary); width:18px; height:18px; cursor:pointer; vertical-align:middle;
    }
    .ar-tool-panel a { text-underline-offset:2px; }
    .ar-tool-panel a:hover { color:var(--ar-primary-hover) !important; text-decoration:underline !important; }

    /* ── 卡片：白底在白底上，靠框線和米色標題列分區 ── */
    .ar-card {
      background:#fff; border:1px solid var(--ar-line); border-radius:var(--ar-radius-card);
      box-shadow:var(--ar-shadow-card); overflow:hidden;
    }
    .ar-card__head {
      display:flex; align-items:center; justify-content:space-between; gap:12px;
      padding:14px 20px; background:var(--ar-bg-soft); border-bottom:1px solid var(--ar-line);
    }
    .ar-card__title { margin:0; font-size:18px; font-weight:700; color:var(--ar-ink); letter-spacing:.03em; }
    .ar-card__body { padding:16px 20px; }

    /* ── 標籤：膠囊、淡底、深色字 ── */
    .ar-tag {
      display:inline-flex; align-items:center; gap:4px; padding:2px 12px;
      font-size:14px; font-weight:700; line-height:1.6; white-space:nowrap;
      border:1px solid var(--ar-line-strong); border-radius:var(--ar-radius-pill);
      background:var(--ar-bg-soft); color:var(--ar-text-2);
    }
    .ar-tag--primary { background:var(--ar-primary-soft); border-color:var(--ar-primary-line); color:var(--ar-primary-hover); }
    .ar-tag--success { background:${C.SUCCESS_BG}; border-color:${C.SUCCESS_LINE}; color:${C.SUCCESS_TEXT}; }
    .ar-tag--warning { background:${C.WARNING_BG}; border-color:${C.WARNING_LINE}; color:${C.WARNING_TEXT}; }
    .ar-tag--danger  { background:${C.DANGER_BG};  border-color:${C.DANGER_LINE};  color:${C.DANGER_TEXT}; }
    .ar-tag--info    { background:${C.INFO_BG};    border-color:${C.INFO_LINE};    color:${C.INFO_TEXT}; }

    /* ── 提示框 ── */
    .ar-alert {
      display:flex; gap:10px; align-items:flex-start; padding:12px 16px;
      font-size:15px; line-height:1.7; text-align:left;
      border:1px solid var(--ar-line); border-left-width:5px; border-radius:var(--ar-radius);
      background:var(--ar-bg-soft); color:var(--ar-text);
    }
    .ar-alert--success { background:${C.SUCCESS_BG}; border-color:${C.SUCCESS_LINE}; border-left-color:${C.SUCCESS}; }
    .ar-alert--warning { background:${C.WARNING_BG}; border-color:${C.WARNING_LINE}; border-left-color:${C.WARNING}; }
    .ar-alert--danger  { background:${C.DANGER_BG};  border-color:${C.DANGER_LINE};  border-left-color:${C.DANGER}; }
    .ar-alert--info    { background:${C.INFO_BG};    border-color:${C.INFO_LINE};    border-left-color:${C.INFO}; }

    /* ── 表格：米色表頭、看得見的格線、滑過整列變淡橘 ── */
    .ar-table {
      width:100%; border-collapse:separate; border-spacing:0; font-size:15px; text-align:left;
      border:1px solid var(--ar-line); border-radius:12px; overflow:hidden; background:#fff;
    }
    .ar-table th {
      padding:10px 14px; background:var(--ar-bg-beige); color:var(--ar-ink); font-weight:700;
      border-bottom:1px solid var(--ar-line-strong); white-space:nowrap;
    }
    .ar-table td { padding:10px 14px; border-top:1px solid #ECE8E0; color:var(--ar-text); vertical-align:middle; }
    .ar-table tbody tr:first-child td { border-top:none; }
    .ar-table tbody tr:nth-child(even) td { background:#FBFAF7; }
    .ar-table tbody tr:hover td { background:var(--ar-primary-soft); }

    /* ── 分頁：米色軌道上的白色膠囊 ── */
    .ar-tabs {
      display:inline-flex; flex-wrap:wrap; gap:4px; padding:4px;
      background:var(--ar-bg-beige); border:1px solid var(--ar-line); border-radius:16px;
    }
    .ar-tab {
      display:inline-flex; align-items:center; gap:6px; min-height:40px; padding:6px 18px;
      font-family:var(--ar-font); font-size:15px; font-weight:700; color:var(--ar-text-2);
      background:transparent; border:0; border-radius:var(--ar-radius-pill); cursor:pointer;
      transition:background-color .3s var(--ar-ease), color .3s var(--ar-ease);
    }
    .ar-tab:hover { color:var(--ar-ink); background:rgba(255,255,255,.6); }
    .ar-tab:focus-visible { outline:none; box-shadow:var(--ar-focus); }
    .ar-tab.is-active { background:#fff; color:var(--ar-primary-hover); box-shadow:0 1px 3px rgba(29,28,26,.18); }

    /* ── 工具結果視窗：報告區塊 ── */
    .ar-report { text-align:left; font-size:15px; line-height:1.7; color:var(--ar-text); }
    .ar-scroll { max-height:min(60vh, 480px); overflow-y:auto; padding-right:4px; }
    .ar-intro { margin:0 0 12px; text-align:left; font-size:15px; line-height:1.7; color:var(--ar-text-2); }
    .ar-meta { margin-bottom:12px; font-size:15px; color:var(--ar-text-2); }
    .ar-section {
      margin-bottom:12px; padding:12px 16px; background:#fff;
      border:1px solid var(--ar-line); border-left:5px solid var(--ar-line-strong); border-radius:12px;
    }
    .ar-section--danger  { border-left-color:${C.DANGER}; }
    .ar-section--warning { border-left-color:${C.WARNING}; }
    .ar-section--info    { border-left-color:${C.INFO}; }
    .ar-section--success { border-left-color:${C.SUCCESS}; }
    .ar-section__title {
      display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:6px;
      font-size:16px; font-weight:700; color:var(--ar-ink);
    }
    .ar-list { margin:0; padding-left:22px; }
    .ar-list > li { margin:4px 0; }
    .ar-sublist { margin:4px 0 6px; padding-left:20px; font-size:14px; color:var(--ar-text-2); }
    .ar-note { font-size:14px; color:var(--ar-text-2); }
    .ar-code {
      display:inline-block; padding:0 6px; font-family:Consolas,"Courier New",monospace; font-size:14px;
      color:var(--ar-ink); background:var(--ar-bg-beige); border:1px solid var(--ar-line); border-radius:6px;
    }
    a.ar-code, a.ar-link { text-decoration:underline; text-underline-offset:2px; }
    a.ar-code:hover { border-color:var(--ar-primary); color:var(--ar-primary-hover); }
    .ar-link { color:${C.INFO}; font-weight:700; }
    .ar-link:hover { color:var(--ar-primary-hover); }
    .ar-text-danger  { color:${C.DANGER_TEXT};  font-weight:700; }
    .ar-text-warning { color:${C.WARNING_TEXT}; font-weight:700; }
    .ar-text-success { color:${C.SUCCESS_TEXT}; font-weight:700; }
    .ar-empty { padding:20px; text-align:center; font-size:16px; color:var(--ar-text-2); }
    .ar-empty--ok {
      font-weight:700; color:${C.SUCCESS_TEXT};
      background:${C.SUCCESS_BG}; border:1px solid ${C.SUCCESS_LINE}; border-radius:12px;
    }

    /* ── 簽核步驟：圓形編號＋直線串起來，一眼看出順序 ── */
    .ar-tl { list-style:none; margin:0; padding:0; text-align:left; }
    .ar-tl__item { position:relative; display:flex; gap:14px; padding-bottom:14px; }
    .ar-tl__item:last-child { padding-bottom:0; }
    .ar-tl__item:not(:last-child)::before {
      content:''; position:absolute; left:17px; top:40px; bottom:2px; width:2px; background:var(--ar-line-strong);
    }
    .ar-tl__no {
      flex:0 0 36px; height:36px; border-radius:50%; display:flex; align-items:center; justify-content:center;
      font-size:16px; font-weight:700; color:#fff; background:var(--ar-primary);
    }
    .ar-tl__item--end .ar-tl__no { background:${C.SUCCESS}; }
    .ar-tl__body { flex:1; min-width:0; padding:10px 16px; background:#fff; border:1px solid var(--ar-line); border-radius:12px; }
    .ar-tl__name { font-size:17px; font-weight:700; color:var(--ar-ink); }
    .ar-tl__sub { margin-top:2px; font-size:14px; color:var(--ar-text-2); }

    /* ── 單選卡片：整塊都能點，選中的那張有主色框 ── */
    .ar-choice {
      display:block; margin-bottom:8px; padding:12px 16px; text-align:left; font-size:15px; cursor:pointer;
      background:#fff; border:1px solid var(--ar-line-strong); border-radius:12px;
      transition:border-color .2s var(--ar-ease), background-color .2s var(--ar-ease);
    }
    .ar-choice:hover { border-color:var(--ar-primary); background:var(--ar-primary-soft); }
    .ar-choice:has(input:checked) { border-color:var(--ar-primary); background:var(--ar-primary-soft); box-shadow:inset 0 0 0 1px var(--ar-primary); }
    .ar-choice input { margin:0 8px 0 0; accent-color:var(--ar-primary); transform:scale(1.25); vertical-align:middle; }
    .ar-choice__title { font-size:16px; font-weight:700; color:var(--ar-ink); }
    .ar-choice__meta { display:flex; flex-wrap:wrap; gap:6px 12px; margin:6px 0 0 28px; font-size:14px; color:var(--ar-text-2); }

    /* ── 685 記錄詳細頁卡片（apps/role-definition/05）：上緣主色條＋米色標題列，跟 kintone 白底分得開 ── */
    .ar-detail {
      margin:8px 0 28px; font-family:var(--ar-font); color:var(--ar-text); background:#fff;
      border:1px solid var(--ar-line-strong); border-top:5px solid var(--ar-primary);
      border-radius:20px; box-shadow:var(--ar-shadow-card); overflow:hidden;
    }
    .ar-detail__head {
      display:flex; justify-content:space-between; align-items:center; gap:16px;
      padding:22px 28px; background:var(--ar-bg-soft); border-bottom:1px solid var(--ar-line);
    }
    .ar-detail__title { font-size:26px; font-weight:700; line-height:1.3; color:var(--ar-ink); letter-spacing:.03em; }
    .ar-detail__sub { display:flex; align-items:center; gap:8px; margin-top:6px; font-size:15px; color:var(--ar-text-2); }
    .ar-detail__body { padding:4px 28px 24px; }
    .ar-detail__section, .ar-form-section {
      display:flex; align-items:center; gap:10px; margin-top:8px; padding:20px 0 6px;
      font-family:var(--ar-font); font-size:16px; font-weight:700; color:var(--ar-ink); letter-spacing:.06em;
      border-top:1px solid var(--ar-line);
    }
    .ar-detail__section::before, .ar-form-section::before {
      content:''; flex:0 0 5px; height:18px; border-radius:3px; background:var(--ar-primary);
    }
    .ar-detail__section:first-child { margin-top:0; border-top:none; }
    .ar-detail__row { display:flex; align-items:flex-start; gap:16px; padding:14px 0; border-bottom:1px solid #F0EDE7; }
    .ar-detail__label { flex:0 0 130px; padding-top:2px; font-size:16px; font-weight:700; color:var(--ar-text-2); }
    .ar-detail__value { flex:1; min-width:0; font-size:17px; line-height:1.6; color:var(--ar-ink); }
    .ar-detail__muted { color:var(--ar-text-3); }
    .ar-tag--lg { padding:4px 16px; font-size:15px; }
    .ar-group { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px; }
    .ar-member {
      display:inline-flex; align-items:center; padding:3px 12px; font-size:15px; text-decoration:none;
      color:${C.INFO}; background:#fff; border:1px solid var(--ar-line); border-radius:var(--ar-radius-pill);
      transition:border-color .2s var(--ar-ease), background-color .2s var(--ar-ease);
    }
    .ar-member:hover { border-color:var(--ar-primary); color:var(--ar-primary-hover); background:var(--ar-primary-soft); }
    /* 編輯頁的分區標題（apps/role-definition/06）：比 kintone 欄位名稱大一號，左側主色條 */
    .ar-form-section { border-top-color:var(--ar-line-strong); padding-bottom:8px; }

    /* ── 可搜尋下拉（core/07）── */
    .ar-picker { padding:4px 0; font-family:var(--ar-font); text-align:left; }
    .ar-picker__label { display:block; margin-bottom:6px; font-size:15px; font-weight:700; color:var(--ar-ink); }
    .ar-picker__wrap { position:relative; display:inline-block; }
    .ar-picker--fluid .ar-picker__wrap { display:block; }
    .ar-picker__input {
      box-sizing:border-box; height:44px; padding:8px 14px; font-family:var(--ar-font); font-size:16px; color:var(--ar-text);
      background:#fff; border:1px solid var(--ar-line-strong); border-radius:var(--ar-radius); outline:none;
    }
    .ar-picker--fluid .ar-picker__input { width:100%; }
    .ar-picker__input:focus { border-color:var(--ar-primary); box-shadow:var(--ar-focus); }
    .ar-picker__panel {
      position:absolute; top:calc(100% + 4px); left:0; z-index:9999; overflow-y:auto; background:#fff;
      border:1px solid var(--ar-line-strong); border-radius:12px; box-shadow:var(--ar-shadow-pop);
    }
    .ar-picker--fluid .ar-picker__panel { right:0; }
    .ar-picker__group {
      position:sticky; top:0; z-index:1; padding:6px 14px; font-size:13px; font-weight:700;
      color:var(--ar-text-2); background:var(--ar-bg-soft); border-bottom:1px solid var(--ar-line);
    }
    .ar-picker__opt { padding:10px 14px 10px 22px; font-size:16px; color:var(--ar-text); cursor:pointer; }
    .ar-picker__opt.is-selected { font-weight:700; color:var(--ar-primary-hover); box-shadow:inset 4px 0 0 var(--ar-primary); }
    .ar-picker__opt.is-active { background:var(--ar-primary-soft); }
    .ar-picker__empty { padding:12px 14px; font-size:15px; color:var(--ar-text-3); }

    /* ── 列表頁工具選單（core/09）── */
    .ar-toolbar { display:inline-flex; gap:10px; margin-left:10px; vertical-align:middle; font-family:var(--ar-font); }
    .ar-menu { position:relative; display:inline-block; }
    .ar-menu-btn {
      display:inline-flex; align-items:center; gap:6px; min-height:44px; padding:8px 20px;
      font-family:var(--ar-font); font-size:16px; font-weight:700; letter-spacing:.04em;
      border:1.5px solid; border-radius:var(--ar-radius-pill); cursor:pointer;
      transition:background-color .3s var(--ar-ease), color .3s var(--ar-ease), border-color .3s var(--ar-ease);
    }
    .ar-menu-btn:focus-visible { outline:none; box-shadow:var(--ar-focus); }
    .ar-menu-panel {
      position:absolute; top:calc(100% + 8px); left:0; z-index:1000; min-width:260px;
      padding:6px; white-space:nowrap; background:#fff;
      border:1px solid var(--ar-line-strong); border-radius:var(--ar-radius-card); box-shadow:var(--ar-shadow-pop);
    }
    .ar-menu-item { padding:12px 18px; border-radius:12px; cursor:pointer; transition:background-color .2s var(--ar-ease); }
    .ar-menu-item + .ar-menu-item { margin-top:2px; }
    .ar-menu-item:focus-visible { outline:none; }
    .ar-menu-item__label { font-size:17px; font-weight:700; color:var(--ar-ink); }
    .ar-menu-item__hint { margin-top:2px; font-size:14px; color:var(--ar-text-2); }
    ${groupCss}

    /* ── SweetAlert2：前面加 .swal2-container 提高權重，蓋過 SweetAlert2 自己的樣式 ── */
    .swal2-container .swal2-popup { font-family:var(--ar-font); border-radius:20px; color:var(--ar-text); }
    .swal2-container .swal2-title { color:var(--ar-ink); font-size:22px; font-weight:700; letter-spacing:.03em; }
    .swal2-container .swal2-html-container { font-size:16px; line-height:1.7; color:var(--ar-text); }
    .swal2-container .swal2-actions { gap:10px; }
    .swal2-container .swal2-styled {
      min-height:46px; margin:0; padding:10px 26px; border-radius:var(--ar-radius-pill);
      font-family:var(--ar-font); font-size:16px; font-weight:700; letter-spacing:.04em;
      transition:background-color .3s var(--ar-ease), box-shadow .3s var(--ar-ease);
    }
    .swal2-container .swal2-styled:focus,
    .swal2-container .swal2-styled:focus-visible { box-shadow:var(--ar-focus); }
    .swal2-container .swal2-styled.swal2-confirm { background-color:var(--ar-primary); color:#fff; }
    .swal2-container .swal2-styled.swal2-confirm:hover { background-color:var(--ar-primary-hover); background-image:none; }
    .swal2-container .swal2-styled.swal2-cancel {
      background-color:#fff; color:var(--ar-ink); border:1px solid var(--ar-line-strong);
    }
    .swal2-container .swal2-styled.swal2-cancel:hover { background-color:var(--ar-bg-soft); background-image:none; }
    .swal2-container .swal2-styled.swal2-deny { background-color:${C.DANGER}; color:#fff; }
    .swal2-container .swal2-styled.swal2-deny:hover { background-color:${C.DANGER_TEXT}; background-image:none; }
    .swal2-container .swal2-input, .swal2-container .swal2-select, .swal2-container .swal2-textarea {
      font-family:var(--ar-font); font-size:16px; color:var(--ar-text);
      border:1px solid var(--ar-line-strong); border-radius:var(--ar-radius);
    }
    .swal2-container .swal2-input:focus, .swal2-container .swal2-select:focus, .swal2-container .swal2-textarea:focus {
      border-color:var(--ar-primary); box-shadow:var(--ar-focus); outline:none;
    }
    .swal2-container .swal2-validation-message { background:${C.DANGER_BG}; color:${C.DANGER_TEXT}; font-size:15px; }
    .swal2-container .swal2-timer-progress-bar { background:var(--ar-primary); }
    .swal2-container .swal2-loader { border-color:var(--ar-primary) transparent var(--ar-primary) transparent; }
    /* 圖示：警告改用琥珀，不跟主色橘撞色 */
    .swal2-container .swal2-icon.swal2-warning { border-color:${C.WARNING}; color:${C.WARNING}; }
    .swal2-container .swal2-icon.swal2-info { border-color:${C.INFO}; color:${C.INFO}; }
    .swal2-container .swal2-icon.swal2-question { border-color:${C.TEXT_2}; color:${C.TEXT_2}; }
    .swal2-container .swal2-icon.swal2-error { border-color:${C.DANGER}; color:${C.DANGER}; }
    .swal2-container .swal2-icon.swal2-error [class^="swal2-x-mark-line"] { background-color:${C.DANGER}; }
    .swal2-container .swal2-icon.swal2-success { border-color:${C.SUCCESS}; color:${C.SUCCESS}; }
    .swal2-container .swal2-icon.swal2-success .swal2-success-ring { border-color:rgba(7,149,55,.3); }
    .swal2-container .swal2-icon.swal2-success [class^="swal2-success-line"] { background-color:${C.SUCCESS}; }
  `;

  /** 注入共用樣式；重複呼叫不會重複注入 */
  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  };

  ensureStyle();

  window.ApprovalRouting = window.ApprovalRouting || {};
  window.ApprovalRouting.UI = Object.freeze({ COLORS, GROUP_TONES, FONT, STYLE_ID, ensureStyle });
})();
