function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

assert(manifest.manifest_version === 3, 'manifest_version must be 3');
assert(manifest.options_page === 'options.html', 'options page must exist');
assert(manifest.content_scripts?.[0]?.matches?.includes('<all_urls>'), 'must match all urls');
assert(fs.existsSync(path.join(root, 'options.html')), 'options.html missing');
assert(fs.existsSync(path.join(root, 'options.js')), 'options.js missing');
assert(fs.existsSync(path.join(root, 'element-picker.js')), 'element-picker.js missing');
assert(manifest.permissions?.includes('contextMenus'), 'contextMenus permission required');
assert(!manifest.permissions?.includes('scripting'), 'scripting permission no longer used');
assert(manifest.content_scripts?.[0]?.js?.includes('element-picker.js'), 'element-picker must be loaded');
assert(fs.existsSync(path.join(root, 'scripts/test-extension.js')), 'test script missing');

// defaults.js must load before content.js so FDM_DEFAULTS exists.
const contentJs = manifest.content_scripts[0].js;
assert(contentJs.indexOf('defaults.js') === 0, 'defaults.js must be first content script');
assert(contentJs.indexOf('defaults.js') < contentJs.indexOf('content.js'), 'defaults.js must precede content.js');

// Theme schema must stay complete — content/options/popup all read these keys.
const defaults = require(path.join(root, 'defaults.js'));
for (const key of [
  'brightness', 'contrast', 'sepia', 'grayscale', 'hue',
  'bg', 'fg', 'link', 'border', 'surface',
  'tagBg', 'tagFg', 'tagBorder',
  'detectLightness', 'detectOpacity', 'detectTags',
]) {
  assert(defaults.theme[key] !== undefined, `defaults.theme.${key} missing`);
}
assert(defaults.elementRules !== undefined, 'defaults.elementRules missing');

// Every file referenced by the manifest must exist.
const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  manifest.options_page,
  ...contentJs,
  ...Object.values(manifest.icons || {}),
].filter(Boolean);
for (const file of referenced) {
  assert(fs.existsSync(path.join(root, file)), `manifest references missing file: ${file}`);
}

// No stranded merge conflict markers anywhere in shipped source.
for (const file of fs.readdirSync(root)) {
  if (!/\.(js|json|html|css|md)$/.test(file)) continue;
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  assert(!/^(<{7} |={7}$|>{7} )/m.test(text), `merge conflict markers in ${file}`);
}

console.log('extension tests passed');
