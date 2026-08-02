/* eslint-disable no-undef */
// Single source of truth for extension defaults. Loaded first in every
// context: importScripts() in the service worker, <script> in popup/options,
// content_scripts entry in the manifest, require() in Node test scripts.
const FDM_DEFAULTS = {
  enabled: true,
  siteOverrides: {},
  elementRules: {},
  theme: {
    brightness: 92,
    contrast: 102,
    sepia: 4,
    grayscale: 0,
    hue: 0,
    bg: '#111827',
    fg: '#e5e7eb',
    link: '#93c5fd',
    border: 'rgba(255, 255, 255, 0.14)',
    surface: 'rgba(255, 255, 255, 0.06)',
    tagBg: 'rgba(147, 197, 253, 0.18)',
    tagFg: '#dbeafe',
    tagBorder: 'rgba(147, 197, 253, 0.34)',
    detectLightness: 58,
    detectOpacity: 60,
    detectTags: true,
  },
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = FDM_DEFAULTS;
}
