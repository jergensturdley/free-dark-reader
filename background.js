importScripts('defaults.js');
const DEFAULTS = FDM_DEFAULTS;

function getState() {
  return chrome.storage.local.get(DEFAULTS);
}

async function setEnabled(enabled) {
  await chrome.storage.local.set({ enabled: !!enabled });
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'fdm-adjust-element',
      title: 'Adjust this element',
      contexts: ['page', 'frame', 'selection', 'link', 'image', 'editable']
    });
    chrome.contextMenus.create({
      id: 'fdm-pick-element',
      title: 'Pick element to adjust',
      contexts: ['page', 'frame']
    });
  });
}

function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

async function startPickerOnTab(tabId, options = {}) {
  if (!tabId) return { ok: false, error: 'No active tab' };
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'start-element-picker',
      useLastTarget: !!options.useLastTarget,
      ruleId: options.ruleId || null,
    });
    return { ok: true };
  } catch {
    return { ok: false, error: 'Cannot run on this page. Try a regular website tab.' };
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await getState();
  await chrome.storage.local.set(current);
  setupContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'fdm-adjust-element') {
    startPickerOnTab(tab.id, { useLastTarget: true });
  }
  if (info.menuItemId === 'fdm-pick-element') {
    startPickerOnTab(tab.id, { useLastTarget: false });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'get-state') {
    getState().then(sendResponse);
    return true;
  }

  if (message?.type === 'set-enabled') {
    setEnabled(message.enabled).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message?.type === 'toggle-site') {
    chrome.storage.local.get(DEFAULTS).then(async ({ siteOverrides }) => {
      const url = message.url || sender?.tab?.url || '';
      const hostname = getHostname(url);
      const next = { ...(siteOverrides || {}) };
      next[hostname] = !next[hostname];
      await chrome.storage.local.set({ siteOverrides: next });
      sendResponse({ ok: true, enabled: next[hostname] });
    });
    return true;
  }

  if (message?.type === 'remove-site') {
    chrome.storage.local.get(DEFAULTS).then(async ({ siteOverrides }) => {
      const next = { ...(siteOverrides || {}) };
      delete next[message.hostname];
      await chrome.storage.local.set({ siteOverrides: next });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === 'get-element-rules') {
    getState().then(({ elementRules }) => {
      const host = getHostname(message.url || sender?.tab?.url || '');
      sendResponse({ ok: true, rules: elementRules?.[host] || [] });
    });
    return true;
  }

  if (message?.type === 'start-element-picker') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      startPickerOnTab(tab?.id, message).then(sendResponse);
    });
    return true;
  }

  if (message?.type === 'delete-element-rule') {
    getState().then(async ({ elementRules }) => {
      const host = getHostname(message.url || sender?.tab?.url || '');
      const next = { ...(elementRules || {}) };
      next[host] = (next[host] || []).filter((rule) => rule.id !== message.ruleId);
      if (!next[host].length) delete next[host];
      await chrome.storage.local.set({ elementRules: next });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === 'clear-element-rules') {
    getState().then(async ({ elementRules }) => {
      const host = getHostname(message.url || sender?.tab?.url || '');
      const next = { ...(elementRules || {}) };
      delete next[host];
      await chrome.storage.local.set({ elementRules: next });
      sendResponse({ ok: true });
    });
    return true;
  }
});
