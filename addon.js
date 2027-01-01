#!/usr/bin/env node
// @ts-check
/* Wyarden 3D Monitor — Native Entomatica Add-on v2 Entrypoint.
 *
 * Spawned directly by Entomatica's add-on supervisor (`entry.node: "addon.js"`) with:
 *   ENTOMATICA_ADDON_BUS       path to ~/.entomatica/addons/bus.json
 *   ENTOMATICA_ADDON_ID        "entomatica.wyarden"
 *   ENTOMATICA_ADDON_DATA_DIR  persistent per-add-on data directory
 *   ENTOMATICA_ADDON_DIR       add-on bundle root
 *
 * Flags:
 *   --no-web                   disable the optional loopback browser view
 *   --web-port=<n>             loopback browser port (default: 0 ephemeral)
 */
'use strict';
const path = require('node:path');
const { createBusClient } = require('./lib/bus-client.js');
const { createHubCore } = require('./lib/hub-core.js');
const { createPrefsStore } = require('./lib/prefs.js');
const { createEntoAdapter } = require('./lib/ento-adapter.js');
const { startWebServer } = require('./lib/web-server.js');
const manifest = require('./manifest.json');

/**
 * Boot the Wyarden Entomatica add-on runtime.
 * @param {{
 *   argv?: string[],
 *   env?: NodeJS.ProcessEnv,
 *   rootDir?: string,
 *   endpoint?: string,
 *   token?: string,
 *   busFile?: string,
 *   web?: boolean,
 *   webPort?: number,
 *   reconnect?: boolean,
 *   log?: (level: string, msg: string) => void
 * }} [options]
 */
async function startAddon(options = {}) {
  const argv = options.argv || process.argv.slice(2);
  const env = options.env || process.env;
  const rootDir = options.rootDir || env.ENTOMATICA_ADDON_DIR || __dirname;
  const addonId = env.ENTOMATICA_ADDON_ID || manifest.id;
  const dataDir = env.ENTOMATICA_ADDON_DATA_DIR || null;
  const enableWeb = options.web !== undefined ? options.web : !argv.includes('--no-web');
  const portArg = argv.find(a => a.startsWith('--web-port='));
  const webPort = options.webPort !== undefined
    ? options.webPort
    : (portArg ? Number(portArg.slice('--web-port='.length)) || 0 : 0);

  const log = typeof options.log === 'function'
    ? options.log
    : (level, msg) => process.stderr.write('[wyarden:' + level + '] ' + msg + '\n');

  const prefs = createPrefsStore({ dataDir });
  const core = createHubCore({ log });

  /** @type {{ url: string, baseUrl: string, port: number, token: string, close: () => Promise<any> } | null} */
  let webServer = null;

  const bus = createBusClient({
    addonId,
    version: manifest.version,
    mode: /** @type {'hybrid'} */ (manifest.mode || 'hybrid'),
    busFile: options.busFile || env.ENTOMATICA_ADDON_BUS,
    endpoint: options.endpoint,
    token: options.token,
    reconnect: options.reconnect !== false,
    log
  });

  const adapter = createEntoAdapter({
    bus,
    core,
    prefs,
    log,
    webUrl: () => (webServer ? webServer.url : null)
  });

  adapter.attachBusListeners();

  if (enableWeb) {
    webServer = await startWebServer({ rootDir, adapter, port: webPort, log });
    log('info', 'Loopback browser monitor ready at ' + webServer.baseUrl);
  }

  bus.on('connected', () => {
    if (webServer) {
      bus.announceSurface(webServer.url).catch(err => {
        log('warn', 'control.announce_surface failed: ' + (err instanceof Error ? err.message : String(err)));
      });
    }
  });

  const sweepTimer = setInterval(() => core.sweep(), 60_000);
  if (sweepTimer.unref) sweepTimer.unref();

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(sweepTimer);
    adapter.stop();
    if (webServer && bus.isConnected()) {
      try { await bus.announceSurface(null); } catch { /* closing */ }
    }
    bus.close();
    if (webServer) {
      await webServer.close();
      webServer = null;
    }
  }

  bus.on('shutdown', () => {
    log('info', 'Received bus shutdown notification');
    stop().finally(() => {
      if (require.main === module) process.exit(0);
    });
  });

  await bus.start({ waitForConnect: false });

  return { bus, core, prefs, adapter, webServer, stop };
}

if (require.main === module) {
  startAddon().then(runtime => {
    const onSignal = sig => {
      process.stderr.write('[wyarden:info] Received ' + sig + ', shutting down\n');
      runtime.stop().finally(() => process.exit(0));
    };
    process.on('SIGTERM', () => onSignal('SIGTERM'));
    process.on('SIGINT', () => onSignal('SIGINT'));
  }).catch(err => {
    process.stderr.write('[wyarden:error] Fatal startup error: ' + (err instanceof Error ? err.stack || err.message : String(err)) + '\n');
    process.exit(1);
  });
}

module.exports = { startAddon };
