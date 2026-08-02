(() => {
  if (window.__freeDarkModeContentScriptLoaded) return;
  window.__freeDarkModeContentScriptLoaded = true;

  const STYLE_ID = 'free-dark-mode-style';
  const ROOT_ATTR = 'data-free-dark-mode';
  const MODE_ATTR = 'data-free-dark-mode-mode';
  const SITE_ATTR = 'data-free-dark-mode-site';
  const MIXED_SURFACE_ATTR = 'data-free-dark-mode-mixed-surface';
  const TAG_SURFACE_ATTR = 'data-free-dark-mode-tag';

  // Sites where the built-in mixed-mode detection struggles and needs help.
  // Optional keys: mixedBoost, forceLightMode, mixedSurfaceSelectors.
  const SITE_PROFILES = {
    'alternativeto.net': { mixedBoost: true },
  };

  const DEFAULT_THEME = FDM_DEFAULTS.theme;

  const MEDIA_SELECTOR = 'img, video, canvas, picture, embed, object, iframe, svg image';

  let currentTheme = { ...DEFAULT_THEME };
  let hasRevealedPage = false;
  let pageObserver = null;
  let modeTimerIds = [];
  let isApplyingInternalStyles = false;
  let restyleQueued = false;

  // WeakMap cache: element → last-seen luminance key used to mark it as a mixed
  // surface. Lets markMixedSurfaces() skip re-processing elements whose
  // background hasn't changed, preventing repeated attribute churn on SPAs.
  const mixedSurfaceCache = new WeakMap();

  function getHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
      return location.hostname.replace(/^www\./i, '').toLowerCase();
    }
  }

  function getSiteProfile() {
    return SITE_PROFILES[getHost(location.href)] || null;
  }

  function isAlternativeToSite() {
    return getHost(location.href) === 'alternativeto.net';
  }

  function isRestrictedPage() {
    const protocol = location.protocol;
    if (protocol === 'chrome:' || protocol === 'chrome-extension:' || protocol === 'edge:' || protocol === 'devtools:') {
      return true;
    }
    if (protocol === 'about:' || protocol === 'moz-extension:' || protocol === 'view-source:') {
      return true;
    }
    return false;
  }

  function shouldRun() {
    if (isRestrictedPage()) return false;
    // Avoid double-filtering when all_frames is off; top frame owns page styling.
    if (window !== window.top) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Color utilities
  // ---------------------------------------------------------------------------

  function parseRgba(color) {
    if (!color || color === 'transparent') return null;
    const m = String(color).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] == null ? 1 : Number(m[4])
    };
  }

  function luminance({ r, g, b }) {
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function effectiveBackground(el) {
    let node = el;
    while (node && node.nodeType === 1) {
      const bg = parseRgba(getComputedStyle(node).backgroundColor);
      if (bg && bg.a > 0.85) return bg;
      node = node.parentElement;
    }
    return null;
  }

  function filterChain() {
    return `brightness(var(--ldr-brightness, 95%))
            contrast(var(--ldr-contrast, 100%))
            sepia(var(--ldr-sepia, 3%))
            grayscale(var(--ldr-grayscale, 0%))
            hue-rotate(var(--ldr-hue, 0deg))`;
  }

  function inverseFilterChain() {
    return `brightness(var(--ldr-inv-brightness, 105.26%))
            contrast(var(--ldr-inv-contrast, 100%))
            sepia(0%)
            grayscale(0%)
            hue-rotate(calc(-1 * var(--ldr-hue, 0deg)))`;
  }

  function isPotentialTagElement(el) {
    if (!(el instanceof HTMLElement)) return false;

    const tagName = el.tagName.toLowerCase();
    if (!['a', 'button', 'span', 'div', 'li'].includes(tagName)) return false;

    const rect = el.getBoundingClientRect();
    if (rect.width < 28 || rect.width > 260 || rect.height < 20 || rect.height > 44) return false;

    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    if (text.length < 2 || text.length > 48) return false;

    const classText = [
      typeof el.className === 'string' ? el.className : '',
      el.id || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('data-testid') || ''
    ].join(' ').toLowerCase();
    const href = el.getAttribute('href') || '';
    const hasKeyword = /\b(tag|badge|chip|pill|platform|license|category|label)\b/.test(classText);
    const hasStructuredLink = href.includes('/browse/all/?tag=')
      || href.includes('/platform/')
      || href.includes('/category/')
      || href.includes('/license/');
    const style = getComputedStyle(el);
    const rounded = parseFloat(style.borderTopLeftRadius || '0') >= 8;

    return hasKeyword || hasStructuredLink || rounded;
  }

  // ---------------------------------------------------------------------------
  // Dark-page detection
  // ---------------------------------------------------------------------------

  function hasExplicitDarkHint() {
    const html = document.documentElement;
    const body = document.body;

    const dataColorMode = html.getAttribute('data-color-mode');
    if (dataColorMode === 'dark' || dataColorMode === 'auto') {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      if (dataColorMode === 'dark' || (dataColorMode === 'auto' && prefersDark)) return true;
    }

    // Common theme data attributes: Tailwind, Bootstrap 5, Mantine, Radix,
    // shadcn/ui, next-themes, Chakra UI, Ant Design, Vuetify.
    const themeAttrs = [
      html.getAttribute('data-theme'),
      body ? body.getAttribute('data-theme') : null,
      html.getAttribute('data-bs-theme'),
      html.getAttribute('data-mantine-color-scheme'),
      html.getAttribute('data-radix-theme'),
      html.getAttribute('data-kb-theme'),
      html.getAttribute('data-color-scheme'),
      html.getAttribute('data-ui-theme'),
    ].filter(Boolean).join(' ');
    if (/\b(dark|night|dim)\b/i.test(themeAttrs)) return true;

    // Common dark-mode CSS classes on <html> or <body>
    const classTokens = [
      html.className,
      body ? body.className : '',
    ].join(' ');
    if (/\b(dark|dark-theme|theme-dark|theme--dark|night-mode|dim|darkmode|sl-theme-dark|vp-dark|tw-dark)\b/i.test(classTokens)) return true;

    if (document.querySelector('meta[name="darkreader-lock"]')) return true;

    const metaCS = document.querySelector(
      'meta[name="color-scheme"], meta[name="supported-color-schemes"]'
    );
    if (metaCS && /\bdark\b/i.test(metaCS.getAttribute('content') || '')) return true;

    const computedCS = getComputedStyle(html).colorScheme || '';
    if (/\bdark\b/i.test(computedCS)) return true;

    return false;
  }

  function isAppOrCanvasPage() {
    if (location.hostname === 'excalidraw.com') return true;
    if (document.querySelector('.excalidraw, [data-excalidraw], [role="application"]')) return true;

    const viewportArea = window.innerWidth * window.innerHeight;
    if (!viewportArea) return false;

    const surfaces = Array.from(document.querySelectorAll('canvas, svg'));
    return surfaces.some((el) => {
      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      return rect.width >= window.innerWidth * 0.5
        && rect.height >= window.innerHeight * 0.4
        && area >= viewportArea * 0.35;
    });
  }

  function isYunoHostSite() {
    return Boolean(
      location.pathname.startsWith('/yunohost/admin')
      || location.pathname.startsWith('/yunohost/sso')
      || document.querySelector(
        'link[href*="/yunohost/sso/"], script[src*="/yunohost/sso/"], link[href*="/yunohost/admin/"], script[src*="/yunohost/admin/"], script[data-nuxt-data="nuxt-app"], #__NUXT_DATA__, #__nuxt, #app'
      )
      || /YunoHost Admin/i.test(document.title)
    );
  }

  function revealPage() {
    if (hasRevealedPage) return;
    hasRevealedPage = true;
    document.documentElement.setAttribute(ROOT_ATTR, 'on');
  }

  function setSiteProfile() {
    const root = document.documentElement;
    if (isYunoHostSite()) {
      root.setAttribute(SITE_ATTR, 'yunohost');
      return 'yunohost';
    }

    if (isAlternativeToSite()) {
      root.setAttribute(SITE_ATTR, 'alternativeto');
      return 'alternativeto';
    }

    root.removeAttribute(SITE_ATTR);
    return null;
  }

  function sampleViewport({ rows = 16, cols = 20 } = {}) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const viewportArea = vw * vh;
    let lightHits = 0;
    let darkHits = 0;
    let validHits = 0;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = (col + 0.5) * (vw / cols);
        const y = (row + 0.5) * (vh / rows);
        const el = document.elementFromPoint(x, y);
        if (!el || el === document.documentElement) continue;

        const bg = effectiveBackground(el);
        if (!bg || bg.a < 0.35) continue;
        validHits++;
        if (luminance(bg) > 0.40) lightHits++;
        else if (luminance(bg) < 0.22) darkHits++;
      }
    }

    return {
      viewportArea,
      validHits,
      lightHits,
      darkHits,
      lightRatio: validHits > 0 ? lightHits / validHits : 0,
      darkRatio: validHits > 0 ? darkHits / validHits : 0,
    };
  }

  function shellLooksDark(viewportArea) {
    const alwaysCheck = [document.documentElement, document.body].filter(Boolean);
    const sizedCandidates = [
      document.querySelector('main'),
      document.querySelector('[role="main"]'),
      document.querySelector('#app'),
      document.querySelector('#root'),
      document.querySelector('#__next'),
      document.querySelector('#content'),
      document.querySelector('.main-content'),
      document.querySelector('[class*="content"]'),
      document.querySelector('[class*="layout"]'),
      document.querySelector('[class*="page"]'),
    ].filter((el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width * r.height >= viewportArea * 0.1;
    });

    // Also check the outermost visible wrapper for sites that put
    // content in a container rather than body/main.
    const firstVisibleChild = document.body?.firstElementChild;
    if (firstVisibleChild && !alwaysCheck.includes(firstVisibleChild)) {
      const r = firstVisibleChild.getBoundingClientRect();
      if (r.width * r.height >= viewportArea * 0.1) {
        sizedCandidates.push(firstVisibleChild);
      }
    }

    const shellCandidates = [...new Set([...alwaysCheck, ...sizedCandidates])];
    let darkShellVotes = 0;
    let shellTotal = 0;

    // Check if background color was set to #111827 by OUR "initializing" state.
    // If so, it will've poisoned the luminance detection.
    const isOurInit = document.documentElement.getAttribute(ROOT_ATTR) === 'initializing';

    for (const el of shellCandidates) {
      const style = getComputedStyle(el);
      const bg = parseRgba(style.backgroundColor);
      if (!bg || bg.a < 0.85) continue;

      // Ignore background colors matching our own injected "initializing" background
      if (isOurInit && bg.r === 17 && bg.g === 24 && bg.b === 39) continue;

      shellTotal++;
      if (luminance(bg) < 0.25) darkShellVotes++;
    }

    return shellTotal > 0 && darkShellVotes / shellTotal >= 0.4;
  }

  // Returns 'dark' | 'light' | 'mixed'.
  // 'mixed' = dark shell with significant light content islands (e.g. alternativeto.net).
  // 'dark'  = already-dark page — do nothing.
  // 'light' = light/neutral page — apply darkening filter.
  function detectPageMode() {
    const siteProfile = getSiteProfile();
    if (siteProfile?.forceLightMode) return 'light';
    if (isYunoHostSite()) return 'mixed';
    if (isAppOrCanvasPage()) return 'dark';

    const sample = sampleViewport();
    const { lightRatio, darkRatio, validHits, viewportArea } = sample;

    if (validHits > 0 && lightRatio >= 0.50) return 'light';

    const shellIsDark = shellLooksDark(viewportArea);
    const hasLightIslands = validHits > 0 && lightRatio >= 0.08;
    const hasExplicitDark = hasExplicitDarkHint();

    // Site-specific boost: lower the bar for mixed mode on known tricky sites.
    const mixedBoost = !!siteProfile?.mixedBoost;

    if (shellIsDark && hasLightIslands) return 'mixed';
    if (mixedBoost && shellIsDark && lightRatio > 0.04) return 'mixed';
    if (hasExplicitDark && !hasLightIslands) return 'dark';
    if (hasExplicitDark && lightRatio < 0.08 && darkRatio > 0.55) return 'dark';
    if (hasLightIslands) return 'mixed';
    if (validHits > 0 && lightRatio < 0.10 && darkRatio > 0.40) return 'dark';

    return 'light';
  }

  // ---------------------------------------------------------------------------
  // Mixed-surface marking
  // ---------------------------------------------------------------------------

  function clearMixedSurfaces() {
    document.querySelectorAll(`[${MIXED_SURFACE_ATTR}="on"]`).forEach((el) => {
      el.removeAttribute(MIXED_SURFACE_ATTR);
      mixedSurfaceCache.delete(el);
    });
    document.querySelectorAll(`[${TAG_SURFACE_ATTR}="on"]`).forEach((el) => {
      el.removeAttribute(TAG_SURFACE_ATTR);
    });
  }

  function markMixedSurfaces() {
    clearMixedSurfaces();

    const mode = document.documentElement.getAttribute(MODE_ATTR);
    if (mode !== 'mixed' && !isAlternativeToSite()) return;

    const siteProfile = getSiteProfile();
    if (siteProfile?.mixedSurfaceSelectors?.length) {
      document.querySelectorAll(siteProfile.mixedSurfaceSelectors.join(', ')).forEach((el) => {
        if (!(el instanceof HTMLElement)) return;
        el.setAttribute(MIXED_SURFACE_ATTR, 'on');
        const block = el.closest('article, section, li, div');
        if (block instanceof HTMLElement) {
          block.setAttribute(MIXED_SURFACE_ATTR, 'on');
        }
      });
    }

    const viewportArea = window.innerWidth * window.innerHeight;
    if (!viewportArea) return;

    const candidates = Array.from(document.querySelectorAll('main, article, section, div, li, form, aside, dialog, a, button, span'));
    const opacityThreshold = (currentTheme.detectOpacity ?? DEFAULT_THEME.detectOpacity) / 100;
    const lightnessThreshold = (currentTheme.detectLightness ?? DEFAULT_THEME.detectLightness) / 100;
    for (const el of candidates) {
      if (!(el instanceof HTMLElement)) continue;
      if (el === document.body || el === document.documentElement) continue;

      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      const tagName = el.tagName.toLowerCase();
      const isFormLike = tagName === 'form' || tagName === 'dialog';
      const isInteractiveSurface = tagName === 'a' || tagName === 'button';
      const isTagLike = currentTheme.detectTags && isPotentialTagElement(el);

      if (rect.width < window.innerWidth * (isTagLike ? 0.02 : isInteractiveSurface ? 0.08 : isFormLike ? 0.18 : 0.22)) continue;
      if (rect.height < (isTagLike ? 22 : isInteractiveSurface ? 36 : isFormLike ? 72 : 96)) continue;
      if (area < viewportArea * (isTagLike ? 0.0005 : isInteractiveSurface ? 0.0025 : isFormLike ? 0.008 : 0.015)) continue;

      const style = getComputedStyle(el);
      const bg = parseRgba(style.backgroundColor);
      if (!bg || bg.a < opacityThreshold) continue;
      const lum = luminance(bg);
      if (lum < lightnessThreshold) continue;

      const textLength = (el.innerText || '').trim().length;
      if (textLength < (isTagLike || isInteractiveSurface ? 2 : 8) && el.children.length < 1) continue;

      // Skip if this element was already processed with the same luminance bucket
      // (rounded to 2dp) to avoid redundant attribute writes on MutationObserver bursts.
      const lumKey = `${Math.round(lum * 100)}:${isTagLike ? 1 : 0}`;
      if (mixedSurfaceCache.get(el) === lumKey) continue;
      mixedSurfaceCache.set(el, lumKey);

      el.setAttribute(MIXED_SURFACE_ATTR, 'on');
      if (isTagLike) el.setAttribute(TAG_SURFACE_ATTR, 'on');

      const container = el.closest('article, section, li, div, form, aside, dialog, a, button, span');
      if (container instanceof HTMLElement) {
        container.setAttribute(MIXED_SURFACE_ATTR, 'on');
        if (isTagLike) container.setAttribute(TAG_SURFACE_ATTR, 'on');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Restyle scheduling
  // ---------------------------------------------------------------------------

  function runWithInternalStyleGuard(fn) {
    isApplyingInternalStyles = true;
    try {
      fn();
    } finally {
      isApplyingInternalStyles = false;
    }
  }

  function performRestylePass() {
    markMixedSurfaces();
  }

  // Restyle debounce: microtask is too eager for heavy mixed-surface scans on
  // large pages triggered by MutationObserver burst. Use a short timer instead
  // so many rapid mutations collapse into a single pass.
  const RESTYLE_DEBOUNCE_MS = 120;
  let restyleTimer = null;

  function queueRestylePass() {
    if (restyleQueued || isApplyingInternalStyles) return;
    // Only mixed mode (and alternativeto's forced surface pass) needs restyling.
    const mode = document.documentElement.getAttribute(MODE_ATTR);
    if (mode !== 'mixed' && !isAlternativeToSite()) return;
    restyleQueued = true;
    if (restyleTimer) clearTimeout(restyleTimer);
    restyleTimer = setTimeout(() => {
      restyleQueued = false;
      restyleTimer = null;
      runWithInternalStyleGuard(() => performRestylePass());
    }, RESTYLE_DEBOUNCE_MS);
  }

  // ---------------------------------------------------------------------------
  // CSS injection — filter-first, contrast-preserving
  // ---------------------------------------------------------------------------

  /**
   * CSP-safe style injection.
   * On sites with strict 'style-src', inline <style> tags are blocked even if added by a content script.
   * We use CSSStyleSheet.replaceSync() which is generally exempt from CSP 'style-src'
   * because it doesn't involve "unsafe-inline" parsing of a string into the DOM.
   */
  let adoptedSheet = null;
  function injectStyles() {
    if (document.getElementById(STYLE_ID) || adoptedSheet) return;

    const cssText = `
      /* ── Anti-FOUC: Hide page until mode is determined ─────────────────── */
      html[${ROOT_ATTR}="initializing"] {
        background: #111827 !important;
        color: #e5e7eb !important;
      }
      html[${ROOT_ATTR}="initializing"] body {
        visibility: hidden !important;
      }

      html[${ROOT_ATTR}="on"] {
        transition: none !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"],
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] {
        color-scheme: dark !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] {
        color-scheme: dark !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] {
        color-scheme: dark !important;
      }

      /* ── Dark-page mode: true no-op ─────────────────────────────────────── */
      /* Site is already dark. Touch nothing — no filters, no color overrides, */
      /* no color-scheme forcing. Let the site render entirely on its own.     */
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="dark"] {}

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] {
        filter: ${filterChain()} !important;
        background: var(--ldr-bg, #111827) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] body {
        background-color: var(--ldr-bg, #111827) !important;
      }

      /* Re-invert media so photos/video look natural after the page filter. */
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] ${MEDIA_SELECTOR} {
        filter: ${inverseFilterChain()} !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] {
        background: var(--ldr-bg, #111827) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] {
        filter: ${filterChain()} !important;
        isolation: isolate;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
        box-shadow: none !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] :is(div, article, section, header, footer, aside, ul, ol, li, dl, form, dialog, p, span, label, strong, em, small, a, button) {
        color: inherit !important;
        border-color: inherit !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"]:is(article, section, div, li, form, aside, dialog, a, button) {
        background-image: none !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] :is(h1, h2, h3, h4, h5, h6, p, span, strong, em, li, dt, dd, small, label, button) {
        color: inherit !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] :is(pre, code, blockquote, table, thead, tbody, tfoot, tr, th, td) {
        background-color: transparent !important;
        color: inherit !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] a,
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] a:visited {
        color: var(--ldr-link, #93c5fd) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] ${MEDIA_SELECTOR} {
        filter: ${inverseFilterChain()} !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] button,
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] button[${MIXED_SURFACE_ATTR}="on"],
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] a[${MIXED_SURFACE_ATTR}="on"] {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${TAG_SURFACE_ATTR}="on"] {
        background-color: var(--ldr-tag-bg, rgba(147, 197, 253, 0.18)) !important;
        color: var(--ldr-tag-fg, #dbeafe) !important;
        border-color: var(--ldr-tag-border, rgba(147, 197, 253, 0.34)) !important;
        background-image: none !important;
        box-shadow: none !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] :is(input:not([type="color"]):not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, select) {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
        color-scheme: dark !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] #__nuxt,
      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] body,
      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] main {
        background-color: transparent !important;
        color: var(--ldr-fg, #e5e7eb) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] :is(.bg-base-100, .bg-base-200, .bg-base-300, .card, .alert, .menu, .join, .join-item, .input, .select, .mockup-browser .input) {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
        background-image: none !important;
        box-shadow: none !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] :is(.btn, .btn-outline, .btn-ghost):not(.btn-primary):not(.btn-success):not(.btn-info):not(.btn-error) {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
        box-shadow: none !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] :is(.btn-primary, .btn-success, .btn-info, .btn-error) {
        color: #fff !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] :is(.input, .select, .input-bordered, .select-bordered) {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] :is(.text-base-content, .label, .footer, .menu, .card, .alert, .link, .link-hover, h1, h2, h3, h4, h5, h6, p, span, small, strong) {
        color: var(--ldr-fg, #e5e7eb) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] a:not(.btn) {
        color: var(--ldr-link, #93c5fd) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="yunohost"] :is(.border-base-300, .card-bordered, .border, .border-t) {
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] :is(main, article, section, aside, form, li, div[class], article[class], section[class]) {
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] :is(article, section, aside, form, li, div):where(:not(img):not(video):not(canvas):not(svg)):has(> h1, > h2, > h3, > p, > ul, > ol),
      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] :is(main > div, article > div, section > div):where(:not(img):not(video):not(canvas):not(svg)) {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
        background-image: none !important;
        box-shadow: none !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] :is(h1, h2, h3, h4, h5, h6, p, span, li, dt, dd, small, strong, label) {
        color: inherit !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] :is(input:not([type="color"]):not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, select, button, a[role="button"]) {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] [${TAG_SURFACE_ATTR}="on"],
      html[${ROOT_ATTR}="on"][${SITE_ATTR}="alternativeto"] :is(
        a[href*="/browse/all/?tag="],
        a[href*="/platform/"],
        a[href*="/category/"],
        a[href*="/license/"],
        a[class*="tag" i],
        a[class*="badge" i],
        a[class*="chip" i],
        a[class*="pill" i],
        span[class*="tag" i],
        span[class*="badge" i],
        span[class*="chip" i],
        span[class*="pill" i],
        div[class*="tag" i],
        div[class*="badge" i],
        div[class*="chip" i],
        div[class*="pill" i],
        li[class*="tag" i],
        li[class*="badge" i],
        li[class*="chip" i],
        li[class*="pill" i]
      ) {
        background-color: var(--ldr-tag-bg, rgba(147, 197, 253, 0.18)) !important;
        color: var(--ldr-tag-fg, #dbeafe) !important;
        border-color: var(--ldr-tag-border, rgba(147, 197, 253, 0.34)) !important;
        background-image: none !important;
        box-shadow: none !important;
      }

      /* ── Floating UI (light mode only) ───────────────────────────────────── */
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] :is(dialog, [role="dialog"], [role="menu"], [role="listbox"], [aria-modal="true"], [popover]) {
        background-color: var(--ldr-bg, #111827) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      /* ── Structural containers (light mode only) ─────────────────────────  */
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] body {
        background-color: var(--ldr-bg, #111827) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] :is(main, article, section, nav, header, footer, aside) {
        background-color: transparent !important;
        color: inherit !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] :is(pre, code, blockquote, table, thead, tbody, tfoot, tr, th, td) {
        background-color: transparent !important;
        color: inherit !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] :is(h1, h2, h3, h4, h5, h6) {
        color: var(--ldr-fg, #e5e7eb) !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] a,
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] a:visited {
        color: var(--ldr-link, #93c5fd) !important;
      }

      /* ── Neutral form fields (light mode only) ───────────────────────────  */
      /* Buttons excluded — they carry semantic brand/action color.           */
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] input:not([type="color"]):not([type="range"]):not([type="checkbox"]):not([type="radio"]),
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] textarea,
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] select {
        background-color: var(--ldr-surface, rgba(255, 255, 255, 0.06)) !important;
        color: var(--ldr-fg, #e5e7eb) !important;
        border-color: var(--ldr-border, rgba(255, 255, 255, 0.14)) !important;
        color-scheme: dark !important;
      }

      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] input::placeholder,
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] textarea::placeholder {
        color: rgba(229, 231, 235, 0.55) !important;
      }

      /* ── Selection ───────────────────────────────────────────────────────  */
      html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"] ::selection {
        background: rgba(147, 197, 253, 0.35) !important;
        color: inherit !important;
      }

      html[${ROOT_ATTR}="on"]::-webkit-scrollbar {
        background: #1a1f2e;
      }

      html[${ROOT_ATTR}="on"]::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.18);
        border-radius: 4px;
      }

      html[${ROOT_ATTR}="on"]::-webkit-scrollbar-thumb:hover {
        background: rgba(255, 255, 255, 0.28);
      }

      html[${ROOT_ATTR}="on"]::-webkit-scrollbar-track {
        background: #13161f;
      }

      @media (prefers-contrast: more) {
        html[${ROOT_ATTR}="on"][${MODE_ATTR}="light"],
        html[${ROOT_ATTR}="on"][${MODE_ATTR}="mixed"] [${MIXED_SURFACE_ATTR}="on"] {
          filter: brightness(90%) contrast(100%) !important;
        }
      }

      @media (forced-colors: active) {
        html[${ROOT_ATTR}="on"] {
          filter: none !important;
        }
        html[${ROOT_ATTR}="on"] ${MEDIA_SELECTOR},
        html[${ROOT_ATTR}="on"] [${MIXED_SURFACE_ATTR}="on"] ${MEDIA_SELECTOR} {
          filter: none !important;
        }
      }
    `;

    // Attempt adoptedStyleSheets first (CSP-safe)
    if (document.adoptedStyleSheets) {
      try {
        adoptedSheet = new CSSStyleSheet();
        adoptedSheet.replaceSync(cssText);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, adoptedSheet];
        return;
      } catch (e) {
        console.warn('[Free Dark Mode] Failed to adopt stylesheet, falling back to <style> injection', e);
      }
    }

    // Fallback to traditional <style> element
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = cssText;
    document.documentElement.appendChild(style);
  }

  function setTheme(theme) {
    const t = { ...DEFAULT_THEME, ...(theme || {}) };
    currentTheme = t;
    const root = document.documentElement;
    root.style.setProperty('--ldr-brightness', `${t.brightness}%`);
    root.style.setProperty('--ldr-contrast', `${t.contrast}%`);
    root.style.setProperty('--ldr-sepia', `${t.sepia}%`);
    root.style.setProperty('--ldr-grayscale', `${t.grayscale}%`);
    root.style.setProperty('--ldr-hue', `${t.hue}deg`);
    root.style.setProperty('--ldr-bg', t.bg);
    root.style.setProperty('--ldr-fg', t.fg);
    root.style.setProperty('--ldr-link', t.link);
    root.style.setProperty('--ldr-border', t.border);
    root.style.setProperty('--ldr-surface', t.surface);
    root.style.setProperty('--ldr-tag-bg', t.tagBg);
    root.style.setProperty('--ldr-tag-fg', t.tagFg);
    root.style.setProperty('--ldr-tag-border', t.tagBorder);

    const invBrightness = t.brightness > 0 ? (10000 / t.brightness) : 100;
    const invContrast = t.contrast > 0 ? (10000 / t.contrast) : 100;
    root.style.setProperty('--ldr-inv-brightness', `${invBrightness}%`);
    root.style.setProperty('--ldr-inv-contrast', `${invContrast}%`);
  }

  // ---------------------------------------------------------------------------
  // Mode lifecycle
  // ---------------------------------------------------------------------------

  function setMode(isInitial = false) {
    const currentMode = document.documentElement.getAttribute(MODE_ATTR);
    const newMode = detectPageMode();

    // Sticky modes: once light/mixed is applied, only downgrade to 'dark' on a
    // strong signal — sampling alone can misread our own darkened page.
    if (!isInitial && newMode === 'dark' && currentMode && currentMode !== 'dark') {
      const strongDarkSignal = hasExplicitDarkHint() || isAppOrCanvasPage();
      if (!strongDarkSignal) return;
    }

    if (!isInitial && currentMode === newMode) return;

    document.documentElement.setAttribute(MODE_ATTR, newMode);
    runWithInternalStyleGuard(() => performRestylePass());
  }

  function clearScheduledModeChecks() {
    for (const timerId of modeTimerIds) {
      clearTimeout(timerId);
    }
    modeTimerIds = [];
  }

  function scheduleSetMode() {
    clearScheduledModeChecks();

    const runInitialPass = () => {
      setMode(true);
      revealPage();
    };

    const scheduleFollowUps = () => {
      modeTimerIds.push(setTimeout(() => setMode(), 800));
      modeTimerIds.push(setTimeout(() => setMode(), 2500));
      // Extra pass for extremely lazy SPAs that finish rendering after 2.5s
      modeTimerIds.push(setTimeout(() => setMode(), 4500));
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        requestAnimationFrame(runInitialPass);
        scheduleFollowUps();
      }, { once: true });
    } else {
      runInitialPass();
      scheduleFollowUps();
    }
  }

  function observePageChanges() {
    if (pageObserver) {
      pageObserver.disconnect();
    }

    pageObserver = new MutationObserver(() => {
      if (isApplyingInternalStyles) return;
      queueRestylePass();
    });

    const target = document.body || document.documentElement;
    pageObserver.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  function clearExtensionState() {
    clearScheduledModeChecks();
    if (pageObserver) {
      pageObserver.disconnect();
      pageObserver = null;
    }
    const root = document.documentElement;
    root.setAttribute(ROOT_ATTR, 'off');
    root.removeAttribute(MODE_ATTR);
    root.removeAttribute(SITE_ATTR);
    clearMixedSurfaces();
    for (const prop of [
      '--ldr-brightness', '--ldr-contrast', '--ldr-sepia', '--ldr-grayscale', '--ldr-hue',
      '--ldr-bg', '--ldr-fg', '--ldr-link', '--ldr-border', '--ldr-surface',
      '--ldr-tag-bg', '--ldr-tag-fg', '--ldr-tag-border',
      '--ldr-inv-brightness', '--ldr-inv-contrast'
    ]) {
      root.style.removeProperty(prop);
    }
  }

  function setEnabled(enabled) {
    injectStyles();
    const root = document.documentElement;
    hasRevealedPage = false;
    setSiteProfile();

    if (!enabled) {
      clearExtensionState();
      return;
    }

    // Set to initializing BEFORE any async calls or heavy logic
    root.setAttribute(ROOT_ATTR, 'initializing');

    root.setAttribute(MODE_ATTR, isYunoHostSite() ? 'mixed' : 'light');
  }

  // Never leave the page hidden if mode detection stalls (slow DOMContentLoaded,
  // dropped timer, etc.). Reveal with the provisional mode instead.
  const REVEAL_FAILSAFE_MS = 3000;

  async function sync() {
    if (!shouldRun()) return;

    // Immediate early-injection before awaiting background state.
    // We don't know yet if enabled=true, so ROOT_ATTR only gets a provisional
    // "initializing" value; the CSS is inert until the attribute is set.
    injectStyles();
    setSiteProfile();

    const root = document.documentElement;
    if (!root.hasAttribute(ROOT_ATTR)) {
      root.setAttribute(ROOT_ATTR, 'initializing');
      root.setAttribute(MODE_ATTR, isYunoHostSite() ? 'mixed' : 'light');
    }

    try {
      const { enabled, siteOverrides, theme } = await chrome.runtime.sendMessage({ type: 'get-state' });
      const host = getHost(location.href);
      const siteEnabled = Object.prototype.hasOwnProperty.call(siteOverrides || {}, host)
        ? siteOverrides[host]
        : enabled;
      setTheme(theme);
      if (siteEnabled) {
        setEnabled(true);
        scheduleSetMode();
        observePageChanges();
        setTimeout(() => {
          if (root.getAttribute(ROOT_ATTR) === 'initializing') revealPage();
        }, REVEAL_FAILSAFE_MS);
      } else {
        clearExtensionState();
      }
    } catch {
      // Background unreachable (restricted frame, extension teardown). Fail
      // open: clear our attributes so the anti-FOUC rule can't hide the page.
      clearExtensionState();
    }
  }

  if (shouldRun()) {
    sync();

    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'refresh-dark-mode') {
        sync();
      }
    });

    // React to storage changes for immediate updates.
    // - Quick path: if only `theme` changed, apply it directly via `setTheme()`.
    // - Otherwise debounce a full `sync()` so content scripts pick up new state.
    const STORAGE_SYNC_DEBOUNCE = 150;
    let storageSyncTimer = null;

    if (chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;

        const keys = Object.keys(changes || {});

        // Fast path: only theme changed -> update CSS variables immediately
        if (keys.length === 1 && changes.theme) {
          setTheme(changes.theme.newValue || DEFAULT_THEME);
          return;
        }

        // Debounce heavier work (enabled, siteOverrides)
        if (storageSyncTimer) clearTimeout(storageSyncTimer);
        storageSyncTimer = setTimeout(() => {
          storageSyncTimer = null;
          sync();
        }, STORAGE_SYNC_DEBOUNCE);
      });
    }
  }
})();
