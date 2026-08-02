async function getState() {
  return chrome.runtime.sendMessage({ type: 'get-state' });
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function setPickerStatus(text, isError = false) {
  const el = document.getElementById('picker-status');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', isError);
}

function getTabHost(url) {
  try {
    if (!url || !/^https?:/i.test(url)) return null;
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

async function setEnabled(enabled) {
  await chrome.runtime.sendMessage({ type: 'set-enabled', enabled });
  const tab = await getActiveTab();
  if (tab?.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'refresh-dark-mode' }).catch(() => {});
  }
}

async function startPicker(options = {}) {
  const tab = await getActiveTab();
  if (!tab?.id) {
    setPickerStatus('No active tab found.', true);
    return;
  }

  const response = await chrome.runtime.sendMessage({
    type: 'start-element-picker',
    ...options,
    url: tab.url,
  });

  if (response?.ok) {
    setPickerStatus('Picker active on page. Click an element, then save your tweaks.');
    window.close();
    return;
  }

  setPickerStatus(response?.error || 'Could not start picker on this page.', true);
}

function updateSiteStatus() {
  const hint = document.getElementById('site-status');
  if (!hint) return;
  getActiveTab().then(async (tab) => {
    if (!tab?.url) { hint.textContent = ''; return; }
    const state = await getState();
    const host = getHostname(tab.url);
    const overridden = Object.prototype.hasOwnProperty.call(state.siteOverrides || {}, host);
    if (overridden) {
      const siteOn = state.siteOverrides[host];
      hint.textContent = siteOn ? `Site enabled (${host})` : `Site disabled (${host})`;
    } else {
      hint.textContent = '';
    }
  });
}

async function renderRules() {
  const tab = await getActiveTab();
  const list = document.getElementById('rule-list');
  const clearBtn = document.getElementById('clear-rules');
  if (!list || !tab?.url) return;

  const response = await chrome.runtime.sendMessage({
    type: 'get-element-rules',
    url: tab.url,
  });

  const rules = response?.rules || [];
  list.innerHTML = '';
  if (clearBtn) clearBtn.hidden = rules.length === 0;

  if (!rules.length) {
    return;
  }

  for (const rule of rules) {
    const item = document.createElement('div');
    item.className = 'rule-item';

    const copy = document.createElement('div');
    copy.className = 'rule-copy';
    const name = document.createElement('span');
    name.className = 'rule-name';
    name.textContent = rule.name || rule.selector;
    copy.appendChild(name);

    const actions = document.createElement('div');
    actions.className = 'rule-actions';

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn-secondary';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => startPicker({ ruleId: rule.id }));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-ghost';
    remove.textContent = 'Delete';
    remove.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({
        type: 'delete-element-rule',
        ruleId: rule.id,
        url: tab.url,
      });
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, { type: 'refresh-element-rules' }).catch(() => {});
      }
      await renderRules();
    });

    actions.append(edit, remove);
    item.append(copy, actions);
    list.appendChild(item);
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const enabledEl = document.getElementById('enabled');
  const toggleSiteEl = document.getElementById('toggle-site');
  const pickElementEl = document.getElementById('pick-element');
  const adjustElementEl = document.getElementById('adjust-element');
  const clearRulesEl = document.getElementById('clear-rules');

  const state = await getState();
  enabledEl.checked = !!state.enabled;

  const tab = await getActiveTab();
  if (!getTabHost(tab?.url)) {
    pickElementEl.disabled = true;
    adjustElementEl.disabled = true;
    setPickerStatus('Element picker is only available on normal web pages.');
  }

  enabledEl.addEventListener('change', async () => {
    await setEnabled(enabledEl.checked);
  });

  toggleSiteEl.addEventListener('click', async () => {
    const activeTab = await getActiveTab();
    if (!activeTab?.id) return;
    const response = await chrome.runtime.sendMessage({ type: 'toggle-site', url: activeTab.url });
    if (response?.ok) {
      chrome.tabs.sendMessage(activeTab.id, { type: 'refresh-dark-mode' }).catch(() => {});
      updateSiteStatus();
    }
  });

  pickElementEl.addEventListener('click', () => startPicker({ useLastTarget: false }));
  adjustElementEl.addEventListener('click', () => startPicker({ useLastTarget: true }));

  clearRulesEl.addEventListener('click', async () => {
    const activeTab = await getActiveTab();
    if (!activeTab?.url) return;
    await chrome.runtime.sendMessage({ type: 'clear-element-rules', url: activeTab.url });
    if (activeTab.id) {
      chrome.tabs.sendMessage(activeTab.id, { type: 'refresh-element-rules' }).catch(() => {});
    }
    await renderRules();
  });

  updateSiteStatus();
  await renderRules();
});
