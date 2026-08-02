(() => {
  const PICKER_STYLE_ID = 'free-dark-mode-picker-style';
  const RULES_STYLE_ID = 'free-dark-mode-element-rules';
  const CUSTOM_ATTR = 'data-fdm-custom';

  const DEFAULT_RULE = {
    brightness: 90,
    contrast: 100,
    sepia: 3,
    grayscale: 0,
    hue: 0,
    textColor: '#e5e7eb',
    bgColor: '#1a1f2e',
    applyDarken: true,
    applyTextColor: true,
    applyBgColor: false,
  };

  const MEDIA_SELECTOR = 'img, video, canvas, picture, embed, object, iframe, svg image';

  let pickerActive = false;
  let hoverEl = null;
  let selectedEl = null;
  let lastContextMenuTarget = null;
  let overlayEl = null;
  let highlightEl = null;
  let panelEl = null;
  let draftRule = null;

  function getHost() {
    return location.hostname.replace(/^www\./i, '').toLowerCase();
  }

  function isRestrictedPage() {
    const protocol = location.protocol;
    return protocol === 'chrome:'
      || protocol === 'chrome-extension:'
      || protocol === 'edge:'
      || protocol === 'devtools:'
      || protocol === 'about:'
      || protocol === 'moz-extension:'
      || protocol === 'view-source:';
  }

  function shouldRun() {
    if (isRestrictedPage()) return false;
    if (window !== window.top) return false;
    return true;
  }

  function isStableClass(name) {
    if (!name || name.length < 2) return false;
    if (/^[a-f0-9]{6,}$/i.test(name)) return false;
    if (/^css-[a-z0-9]+$/i.test(name)) return false;
    if (/^_[a-z0-9]{5,}$/i.test(name)) return false;
    if (/^sc-[a-z0-9]+$/i.test(name)) return false;
    if (/^[a-z]{1,3}[0-9]{4,}$/i.test(name)) return false;
    return true;
  }

  function selectorMatchesOne(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  function generateSelector(el) {
    if (!(el instanceof Element)) return null;

    if (el.id && /^[a-zA-Z][\w:-]*$/.test(el.id)) {
      const byId = `#${CSS.escape(el.id)}`;
      if (selectorMatchesOne(byId)) return byId;
    }

    const path = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      const classes = Array.from(node.classList).filter(isStableClass).slice(0, 2);
      if (classes.length) {
        part += `.${classes.map((c) => CSS.escape(c)).join('.')}`;
      }

      const parent = node.parentElement;
      if (parent) {
        const index = Array.from(parent.children).indexOf(node) + 1;
        part += `:nth-child(${index})`;
      }

      path.unshift(part);
      const candidate = path.join(' > ');
      if (selectorMatchesOne(candidate)) return candidate;
      node = node.parentElement;
    }

    return path.join(' > ');
  }

  function describeElement(el) {
    if (!(el instanceof Element)) return 'element';
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = Array.from(el.classList).filter(isStableClass).slice(0, 2).map((c) => `.${c}`).join('');
    return `${tag}${id}${cls}` || tag;
  }

  function createId() {
    return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function injectPickerStyles() {
    if (document.getElementById(PICKER_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PICKER_STYLE_ID;
    style.textContent = `
      #fdm-picker-overlay {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        cursor: crosshair;
        background: rgba(8, 10, 16, 0.18);
      }

      #fdm-picker-highlight {
        position: fixed;
        z-index: 2147483647;
        pointer-events: none;
        border: 2px solid #6b9fff;
        border-radius: 4px;
        background: rgba(107, 159, 255, 0.12);
        box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
        transition: all 0.08s ease-out;
      }

      #fdm-picker-panel {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483647;
        width: min(320px, calc(100vw - 32px));
        border-radius: 14px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: #12151c;
        color: #eceef3;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
        font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      #fdm-picker-panel * {
        box-sizing: border-box;
      }

      #fdm-picker-panel .fdm-panel-head {
        padding: 14px 16px 10px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }

      #fdm-picker-panel .fdm-panel-title {
        margin: 0;
        font-size: 14px;
        font-weight: 650;
      }

      #fdm-picker-panel .fdm-panel-target {
        margin: 6px 0 0;
        color: #9399a8;
        font-size: 11px;
        word-break: break-all;
      }

      #fdm-picker-panel .fdm-panel-body {
        padding: 12px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        max-height: 52vh;
        overflow: auto;
      }

      #fdm-picker-panel .fdm-toggle-row,
      #fdm-picker-panel .fdm-field-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }

      #fdm-picker-panel .fdm-toggle-row label,
      #fdm-picker-panel .fdm-field-row label {
        font-size: 12px;
        font-weight: 600;
      }

      #fdm-picker-panel .fdm-slider-wrap {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      #fdm-picker-panel .fdm-slider-meta {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        font-weight: 600;
      }

      #fdm-picker-panel .fdm-slider-meta output {
        color: #6b9fff;
        font-variant-numeric: tabular-nums;
      }

      #fdm-picker-panel input[type="range"] {
        width: 100%;
        accent-color: #6b9fff;
      }

      #fdm-picker-panel input[type="color"] {
        width: 44px;
        height: 30px;
        padding: 0;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 6px;
        background: transparent;
        cursor: pointer;
      }

      #fdm-picker-panel input[type="checkbox"] {
        width: 16px;
        height: 16px;
        accent-color: #6b9fff;
      }

      #fdm-picker-panel .fdm-panel-actions {
        display: flex;
        gap: 8px;
        padding: 12px 16px 16px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }

      #fdm-picker-panel button {
        flex: 1;
        border: 0;
        border-radius: 8px;
        padding: 9px 12px;
        font: inherit;
        font-weight: 650;
        cursor: pointer;
      }

      #fdm-picker-panel .fdm-btn-primary {
        background: #6b9fff;
        color: #0b0d11;
      }

      #fdm-picker-panel .fdm-btn-secondary {
        background: rgba(107, 159, 255, 0.14);
        color: #6b9fff;
      }

      #fdm-picker-panel .fdm-btn-danger {
        background: rgba(240, 113, 120, 0.14);
        color: #f07178;
      }

      #fdm-picker-panel .fdm-hint {
        margin: 0;
        color: #9399a8;
        font-size: 11px;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function ensureOverlay() {
    injectPickerStyles();
    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'fdm-picker-overlay';
      overlayEl.addEventListener('mousemove', onOverlayMove, true);
      overlayEl.addEventListener('click', onOverlayClick, true);
    }
    if (!highlightEl) {
      highlightEl = document.createElement('div');
      highlightEl.id = 'fdm-picker-highlight';
    }
    if (!overlayEl.isConnected) document.documentElement.appendChild(overlayEl);
    if (!highlightEl.isConnected) document.documentElement.appendChild(highlightEl);
  }

  function removeOverlay() {
    overlayEl?.remove();
    highlightEl?.remove();
    hoverEl = null;
  }

  function updateHighlight(el) {
    if (!highlightEl || !(el instanceof Element)) {
      if (highlightEl) highlightEl.style.display = 'none';
      return;
    }
    const rect = el.getBoundingClientRect();
    highlightEl.style.display = 'block';
    highlightEl.style.left = `${rect.left}px`;
    highlightEl.style.top = `${rect.top}px`;
    highlightEl.style.width = `${rect.width}px`;
    highlightEl.style.height = `${rect.height}px`;
  }

  function elementFromOverlayPoint(x, y) {
    overlayEl.style.pointerEvents = 'none';
    const el = document.elementFromPoint(x, y);
    overlayEl.style.pointerEvents = 'auto';
    if (!el || el === document.documentElement || el === document.body) return null;
    if (el.closest('#fdm-picker-panel, #fdm-picker-overlay, #fdm-picker-highlight')) return null;
    return el;
  }

  function onOverlayMove(event) {
    if (!pickerActive || panelEl) return;
    const el = elementFromOverlayPoint(event.clientX, event.clientY);
    if (el !== hoverEl) {
      hoverEl = el;
      updateHighlight(el);
    }
  }

  function onOverlayClick(event) {
    if (!pickerActive || panelEl) return;
    event.preventDefault();
    event.stopPropagation();
    const el = elementFromOverlayPoint(event.clientX, event.clientY);
    if (el) openPanelForElement(el);
  }

  function buildPanel() {
    if (panelEl) panelEl.remove();
    panelEl = document.createElement('div');
    panelEl.id = 'fdm-picker-panel';
    panelEl.innerHTML = `
      <div class="fdm-panel-head">
        <h3 class="fdm-panel-title">Element adjustment</h3>
        <p class="fdm-panel-target" id="fdm-target-label"></p>
      </div>
      <div class="fdm-panel-body">
        <p class="fdm-hint">Tune this element on <strong>${getHost()}</strong>. Saved locally.</p>
        <div class="fdm-toggle-row">
          <label for="fdm-apply-darken">Apply darkening filter</label>
          <input id="fdm-apply-darken" type="checkbox" />
        </div>
        <div class="fdm-slider-wrap" id="fdm-darken-controls">
          <div class="fdm-slider-meta">
            <label for="fdm-brightness">Brightness</label>
            <output id="fdm-brightness-value" for="fdm-brightness">90%</output>
          </div>
          <input id="fdm-brightness" type="range" min="50" max="120" value="90" />
        </div>
        <div class="fdm-toggle-row">
          <label for="fdm-apply-text">Set text color</label>
          <input id="fdm-apply-text" type="checkbox" />
        </div>
        <div class="fdm-field-row" id="fdm-text-controls">
          <label for="fdm-text-color">Text color</label>
          <input id="fdm-text-color" type="color" value="#e5e7eb" />
        </div>
        <div class="fdm-toggle-row">
          <label for="fdm-apply-bg">Set background color</label>
          <input id="fdm-apply-bg" type="checkbox" />
        </div>
        <div class="fdm-field-row" id="fdm-bg-controls">
          <label for="fdm-bg-color">Background</label>
          <input id="fdm-bg-color" type="color" value="#1a1f2e" />
        </div>
      </div>
      <div class="fdm-panel-actions">
        <button type="button" class="fdm-btn-secondary" id="fdm-cancel">Cancel</button>
        <button type="button" class="fdm-btn-danger" id="fdm-delete" hidden>Delete</button>
        <button type="button" class="fdm-btn-primary" id="fdm-save">Save</button>
      </div>
    `;
    document.documentElement.appendChild(panelEl);

    const applyDarken = panelEl.querySelector('#fdm-apply-darken');
    const applyText = panelEl.querySelector('#fdm-apply-text');
    const applyBg = panelEl.querySelector('#fdm-apply-bg');
    const brightness = panelEl.querySelector('#fdm-brightness');
    const brightnessValue = panelEl.querySelector('#fdm-brightness-value');
    const textColor = panelEl.querySelector('#fdm-text-color');
    const bgColor = panelEl.querySelector('#fdm-bg-color');

    const syncVisibility = () => {
      panelEl.querySelector('#fdm-darken-controls').hidden = !applyDarken.checked;
      panelEl.querySelector('#fdm-text-controls').hidden = !applyText.checked;
      panelEl.querySelector('#fdm-bg-controls').hidden = !applyBg.checked;
    };

    applyDarken.addEventListener('change', syncVisibility);
    applyText.addEventListener('change', syncVisibility);
    applyBg.addEventListener('change', syncVisibility);

    brightness.addEventListener('input', () => {
      brightnessValue.textContent = `${brightness.value}%`;
      previewDraft();
    });
    [applyDarken, applyText, applyBg, textColor, bgColor].forEach((input) => {
      input.addEventListener('input', previewDraft);
      input.addEventListener('change', previewDraft);
    });

    panelEl.querySelector('#fdm-cancel').addEventListener('click', stopPicker);
    panelEl.querySelector('#fdm-save').addEventListener('click', saveDraft);
    panelEl.querySelector('#fdm-delete').addEventListener('click', deleteDraft);

    return panelEl;
  }

  function readDraftFromPanel() {
    const panel = panelEl;
    if (!panel) return null;
    return {
      brightness: Number(panel.querySelector('#fdm-brightness').value),
      contrast: 100,
      sepia: 3,
      grayscale: 0,
      hue: 0,
      textColor: panel.querySelector('#fdm-text-color').value,
      bgColor: panel.querySelector('#fdm-bg-color').value,
      applyDarken: panel.querySelector('#fdm-apply-darken').checked,
      applyTextColor: panel.querySelector('#fdm-apply-text').checked,
      applyBgColor: panel.querySelector('#fdm-apply-bg').checked,
    };
  }

  function fillPanelFromDraft(rule) {
    const panel = panelEl;
    panel.querySelector('#fdm-brightness').value = String(rule.brightness);
    panel.querySelector('#fdm-brightness-value').textContent = `${rule.brightness}%`;
    panel.querySelector('#fdm-text-color').value = rule.textColor;
    panel.querySelector('#fdm-bg-color').value = rule.bgColor;
    panel.querySelector('#fdm-apply-darken').checked = !!rule.applyDarken;
    panel.querySelector('#fdm-apply-text').checked = !!rule.applyTextColor;
    panel.querySelector('#fdm-apply-bg').checked = !!rule.applyBgColor;
    panel.querySelector('#fdm-delete').hidden = !rule.id;
    panel.querySelector('#fdm-darken-controls').hidden = !rule.applyDarken;
    panel.querySelector('#fdm-text-controls').hidden = !rule.applyTextColor;
    panel.querySelector('#fdm-bg-controls').hidden = !rule.applyBgColor;
  }

  function previewDraft() {
    if (!selectedEl || !draftRule) return;
    draftRule = { ...draftRule, ...readDraftFromPanel() };
    applyRuleToElement(selectedEl, draftRule, true);
  }

  function applyRuleToElement(el, rule, isPreview = false) {
    if (!(el instanceof HTMLElement)) return;
    el.style.removeProperty('filter');
    el.style.removeProperty('color');
    el.style.removeProperty('background-color');

    if (rule.applyDarken) {
      el.style.setProperty(
        'filter',
        `brightness(${rule.brightness}%) contrast(${rule.contrast}%) sepia(${rule.sepia}%) grayscale(${rule.grayscale}%) hue-rotate(${rule.hue}deg)`,
        'important'
      );
    }
    if (rule.applyTextColor) {
      el.style.setProperty('color', rule.textColor, 'important');
    }
    if (rule.applyBgColor) {
      el.style.setProperty('background-color', rule.bgColor, 'important');
    }

    if (!isPreview) {
      el.setAttribute(CUSTOM_ATTR, rule.id);
    }
  }

  function clearPreview(el) {
    if (!(el instanceof HTMLElement)) return;
    el.style.removeProperty('filter');
    el.style.removeProperty('color');
    el.style.removeProperty('background-color');
  }

  async function getRulesForHost() {
    const host = getHost();
    const { elementRules = {} } = await chrome.storage.local.get({ elementRules: {} });
    return elementRules[host] || [];
  }

  async function persistRules(rules) {
    const host = getHost();
    const { elementRules = {} } = await chrome.storage.local.get({ elementRules: {} });
    elementRules[host] = rules;
    await chrome.storage.local.set({ elementRules });
  }

  function buildRuleCss(rule) {
    const blocks = [];
    const decl = [];

    if (rule.applyDarken) {
      decl.push(`filter: brightness(${rule.brightness}%) contrast(${rule.contrast}%) sepia(${rule.sepia}%) grayscale(${rule.grayscale}%) hue-rotate(${rule.hue}deg) !important`);
      const invB = rule.brightness > 0 ? (10000 / rule.brightness).toFixed(2) : '100';
      blocks.push(`${rule.selector} ${MEDIA_SELECTOR} { filter: brightness(${invB}%) contrast(100%) sepia(0%) grayscale(0%) hue-rotate(0deg) !important; }`);
    }
    if (rule.applyTextColor) {
      decl.push(`color: ${rule.textColor} !important`);
    }
    if (rule.applyBgColor) {
      decl.push(`background-color: ${rule.bgColor} !important`);
    }

    if (decl.length) {
      blocks.unshift(`${rule.selector} { ${decl.join('; ')}; }`);
    }
    return blocks.join('\n');
  }

  async function applyElementRules() {
    const rules = await getRulesForHost();
    let style = document.getElementById(RULES_STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = RULES_STYLE_ID;
      document.documentElement.appendChild(style);
    }

    const css = rules
      .filter((rule) => rule.enabled !== false && rule.selector)
      .map(buildRuleCss)
      .join('\n');

    style.textContent = css;

    for (const rule of rules) {
      if (!rule.selector) continue;
      try {
        document.querySelectorAll(rule.selector).forEach((el) => {
          if (el instanceof HTMLElement) el.setAttribute(CUSTOM_ATTR, rule.id);
        });
      } catch {
        // Ignore invalid selectors from DOM changes.
      }
    }
  }

  function openPanelForElement(el, existingRule = null) {
    selectedEl = el;
    removeOverlay();

    const selector = existingRule?.selector || generateSelector(el);
    draftRule = {
      id: existingRule?.id || createId(),
      selector,
      name: existingRule?.name || describeElement(el),
      enabled: true,
      ...DEFAULT_RULE,
      ...existingRule,
    };

    buildPanel();
    panelEl.querySelector('#fdm-target-label').textContent = `${draftRule.name}\n${draftRule.selector}`;
    fillPanelFromDraft(draftRule);
    previewDraft();
  }

  async function saveDraft() {
    if (!selectedEl || !draftRule || !panelEl) return;
    const next = { ...draftRule, ...readDraftFromPanel(), selector: generateSelector(selectedEl) || draftRule.selector };
    const rules = await getRulesForHost();
    const idx = rules.findIndex((rule) => rule.id === next.id);
    if (idx >= 0) rules[idx] = next;
    else rules.push(next);
    await persistRules(rules);
    clearPreview(selectedEl);
    await applyElementRules();
    stopPicker();
  }

  async function deleteDraft() {
    if (!draftRule?.id) return;
    const rules = await getRulesForHost();
    await persistRules(rules.filter((rule) => rule.id !== draftRule.id));
    if (selectedEl) clearPreview(selectedEl);
    await applyElementRules();
    stopPicker();
  }

  function stopPicker() {
    pickerActive = false;
    if (selectedEl) clearPreview(selectedEl);
    selectedEl = null;
    draftRule = null;
    panelEl?.remove();
    panelEl = null;
    removeOverlay();
  }

  async function startPicker({ useLastTarget = false, ruleId = null } = {}) {
    if (pickerActive) stopPicker();
    pickerActive = true;

    if (ruleId) {
      const rules = await getRulesForHost();
      const rule = rules.find((entry) => entry.id === ruleId);
      if (rule?.selector) {
        try {
          const el = document.querySelector(rule.selector);
          if (el) {
            openPanelForElement(el, rule);
            return;
          }
        } catch {
          // Fall through to manual pick.
        }
      }
    }

    if (useLastTarget && lastContextMenuTarget instanceof Element) {
      openPanelForElement(lastContextMenuTarget);
      return;
    }

    ensureOverlay();
    updateHighlight(null);
  }

  document.addEventListener('contextmenu', (event) => {
    if (event.target instanceof Element) {
      lastContextMenuTarget = event.target;
    }
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && pickerActive) {
      event.preventDefault();
      stopPicker();
    }
  }, true);

  async function init() {
    if (!shouldRun()) return;
    await applyElementRules();
  }

  if (shouldRun()) {
    init();

    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'start-element-picker') {
        startPicker({
          useLastTarget: !!message.useLastTarget,
          ruleId: message.ruleId || null,
        });
      }
      if (message?.type === 'stop-element-picker') {
        stopPicker();
      }
      if (message?.type === 'refresh-element-rules') {
        applyElementRules();
      }
      if (message?.type === 'delete-element-rule') {
        getRulesForHost().then(async (rules) => {
          await persistRules(rules.filter((rule) => rule.id !== message.ruleId));
          await applyElementRules();
        });
      }
    });
  }
})();