import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";


const root = path.resolve(import.meta.dirname, "..");

test("Pilot keeps native windows, first paint and form controls light under a dark system preference", async () => {
  const html = await readFile(path.join(root, "desk/index.html"), "utf8");
  const css = await readFile(path.join(root, "desk/desk.css"), "utf8");
  const rust = await readFile(path.join(root, "desktop/src-tauri/src/lib.rs"), "utf8");
  assert.match(html, /<meta name="color-scheme" content="only light">[^]*<link rel="stylesheet"/u);
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*only light\b/u);
  assert.doesNotMatch(css, /prefers-color-scheme|color-scheme\s*:[^;{}]*dark/iu);
  for (const window of rust.matchAll(/WebviewWindowBuilder::new\([^;]+/gu)) {
    assert.match(window[0], /\.theme\(Some\(tauri::Theme::Light\)\)/u);
  }
});

test("Tauri desktop keeps the Workbench sidecar and untrusted embedded pages in separate capability scopes", async () => {
  const config = JSON.parse(await readFile(path.join(root, "desktop/src-tauri/tauri.conf.json"), "utf8"));
  const capability = JSON.parse(await readFile(path.join(root, "desktop/src-tauri/capabilities/default.json"), "utf8"));
  const rust = await readFile(path.join(root, "desktop/src-tauri/src/lib.rs"), "utf8");
  const sidecar = await readFile(path.join(root, "desktop/scripts/prepare-sidecar.mjs"), "utf8");
  const shortcutScript = await readFile(path.join(root, "scripts/install-desktop-shortcut.ps1"), "utf8");
  assert.equal(config.app.withGlobalTauri, true);
  assert.deepEqual(config.app.windows, []);
  assert.deepEqual(capability.windows, ["main"]);
  assert.ok(capability.permissions.includes("notification:default"));
  assert.match(rust, /WebviewWindowBuilder::new\(&app, "embedded"/);
  assert.match(rust, /matches!\(parsed\.scheme\(\), "http" \| "https"\)/);
  assert.match(rust, /global_shortcut/);
  assert.match(rust, /tauri_plugin_notification/);
  assert.doesNotMatch(rust, /command\.env\("CRAFT_DATA_DIR"/);
  assert.match(rust, /recv_timeout/);
  assert.match(rust, /WebviewUrl::App\("index.html"/);
  assert.match(rust, /workbench_request/);
  // Tauri v2 IPC runs over ipc.localhost; a connect-src that omits it makes every
  // invoke() hang, which looks like a dead install/folder button to the user.
  assert.match(config.app.security.csp, /connect-src[^;]*ipc:/u);
  assert.match(config.app.security.csp, /http:\/\/ipc\.localhost/u);
  assert.match(rust, /fn open_external_url/u);
  assert.match(rust, /open_external_url, install_cli/u);
  // Install must run the official npm command, never an arbitrary package.
  assert.match(rust, /fn install_cli/u);
  assert.match(rust, /@openai\/codex/u);
  assert.match(rust, /@anthropic-ai\/claude-code/u);
  assert.match(rust, /@deepseek-ai\/dsh/u);
  assert.match(rust, /--allow-scripts=/u);
  assert.match(rust, /install_cli, open_managed_browser/u);
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const desktop = JSON.parse(await readFile(path.join(root, "desktop/package.json"), "utf8"));
  assert.equal(config.version, manifest.version);
  assert.equal(desktop.version, manifest.version);
  for (const file of ["Cargo.toml", "Cargo.lock"]) {
    const source = await readFile(path.join(root, "desktop/src-tauri", file), "utf8");
    assert.equal(source.match(/name = "craft-workbench-desktop"\r?\nversion = "([^"]+)"/u)?.[1], manifest.version);
  }
  assert.deepEqual(config.bundle.resources, { "../../dist/runtime/app/": "app/" });
  assert.match(rust, /Craft 本地运行时启动失败：/);
  assert.match(rust, /cli\.to_string_lossy\(\)\.replace\('\\\\', "\/"\)/);
  assert.match(sidecar, /prepareSidecar/);
  // Reusing a .lnk must clear the previous launcher's arguments, not keep them.
  assert.match(shortcutScript, /\$shortcut\.Arguments = \$extraArguments/u);
  assert.match(rust, /Craft API: /);
  assert.match(rust, /dist\/runtime\/app/);
  assert.doesNotMatch(rust, /\.\.\/\.\.\/\.\.\/craft/);
  assert.equal(config.build.frontendDist, "../../desk");
  assert.match(rust, /scripts\/desktop\.mjs/u);
  assert.match(rust, /path != "\/api\/desk"/u);
  assert.match(sidecar, /'native','ledger','hosts'/u);
  assert.match(sidecar, /'routines'/u);
  assert.match(sidecar, /'craft-exec'/u);
  assert.doesNotMatch(sidecar, /require\('craft|runtime-package/);
  assert.match(rust, /fn window_toggle_fullscreen/u);
  assert.match(rust, /window_toggle_maximize, window_toggle_fullscreen/u);
  assert.match(rust, /fn read_clipboard_paths/u);
  assert.match(rust, /craft-files-dropped/u);
  const deskJs = await readFile(path.join(root, "desk/desk.js"), "utf8");
  assert.match(deskJs, /window_toggle_fullscreen/u);
  assert.match(deskJs, /read_clipboard_paths/u);
  assert.match(deskJs, /craft-files-dropped/u);
});
