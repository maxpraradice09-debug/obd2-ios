/* Running inside the Android or iPhone app: Bluetooth, sharing and files go through the phone side
   (window.AndroidBT from Java, window.IOSBridge from ios/OBD2/bridge.js), which answers by calling
   window.__native.*; text from the adapter and the web arrives as base64. */
(function (root) {
  'use strict';
  const bridge = root.AndroidBT || root.IOSBridge;
  if (!bridge) return;

  let nextId = 1;
  const sessions = new Map(), requests = new Map();
  let permissionWaiters = [], searching = null;

  root.__native = {
    open(id) { const s = sessions.get(id); if (s) s.opened(); },
    fail(id, why) { const s = sessions.get(id); sessions.delete(id); if (s) s.failed(new Error(why || 'connect failed')); },
    data(id, b64) { const s = sessions.get(id); if (s) s.data(atob(b64)); },
    closed(id) { const s = sessions.get(id); sessions.delete(id); if (s) s.closed(); },
    permission(granted) { permissionWaiters.forEach(done => done(!!granted)); permissionWaiters = []; },
    found(device) { if (searching) searching.found(device); },
    searched(summary) { if (searching) { const s = searching; searching = null; s.done(summary); } },
    fetched(id, b64) {
      const done = requests.get(id);
      requests.delete(id);
      if (done) done(b64 == null ? null : new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
    },
    theme() { if (root.__appTheme) root.__appTheme(); }
  };

  // Opens an adapter, over Bluetooth or WiFi (address "wifi:host:port"). Same shape as the other links in core.js.
  function open({ log, device, timeout = 45000 }) {
    const via = /^wifi:/.test(device.address) ? 'WiFi' : 'บลูทูธ';
    return new Promise((resolve, reject) => {
      const id = nextId++;
      let onData = () => {}, onClose = () => {};
      const link = {
        name: device.name,
        reopen: () => open({ log, device, timeout }),
        onData(fn) { onData = fn; },
        onClose(fn) { onClose = fn; },
        write(text) { bridge.write(id, text); },
        async close() { sessions.delete(id); bridge.close(id); }
      };
      const timer = setTimeout(() => {
        sessions.delete(id);
        bridge.close(id);
        reject(new Error('timeout'));
      }, timeout);
      sessions.set(id, {
        data: text => onData(text),
        closed: () => onClose(),
        opened() { clearTimeout(timer); log('ต่อ ' + via + ' กับ ' + device.name + ' แล้ว'); resolve(link); },
        failed(e) { clearTimeout(timer); log(via + ': ' + e.message); reject(e); }
      });
      log('กำลังต่อ ' + device.name);
      bridge.connect(id, device.address);
    });
  }

  root.OBD.native = {
    os: root.AndroidBT ? 'android' : 'ios',
    // iPhone only: an MFi adapter has just connected to the phone or left it
    onDevicesChanged: fn => { if (bridge.onDevicesChanged) bridge.onDevicesChanged(fn); },
    open,
    // Paired devices: {list: [{name, address}]} or {error: 'PERMISSION' | 'OFF' | 'NONE'}
    devices: () => JSON.parse(bridge.devices()),
    // what: 'connect' (paired adapters) or 'search' (also new ones, which Android ties to location)
    askPermission: what => new Promise(done => { permissionWaiters.push(done); bridge.askPermission(what); }),
    // Looks for Bluetooth devices nearby and adapters on the WiFi. onFound gets {name, address, kind: 'bt' | 'wifi'};
    // resolves with {wifi: bool, bluetooth: 'OK' | 'OFF' | 'PERMISSION' | 'LOCATION_OFF' | 'FAILED' | 'NONE'}.
    search: onFound => new Promise(done => { searching = { found: onFound, done }; bridge.search(); }),
    stopSearch: () => { searching = null; bridge.stopSearch(); },
    wifiSettings: () => bridge.wifiSettings(),
    appSettings: () => bridge.appSettings && bridge.appSettings(),   // iPhone only: this app's page in Settings
    locationSettings: () => bridge.locationSettings(),
    enableBluetooth: () => bridge.enableBluetooth(),
    bluetoothSettings: () => bridge.bluetoothSettings(),
    copy: text => bridge.copy(text),
    share: (title, text) => bridge.share(title, text),
    save: (name, mime, text) => bridge.save(name, mime, text),   // where it went, or ''
    openUrl: url => bridge.openUrl(url),
    fetchText: url => new Promise(done => {
      const id = nextId++;
      requests.set(id, done);
      bridge.fetch(id, url);
      setTimeout(() => { if (requests.delete(id)) done(null); }, 15000);
    }),
    night: () => bridge.night(),
    bars: dark => bridge.bars(dark),
    immersive: on => bridge.immersive(on)
  };
})(typeof window !== 'undefined' ? window : globalThis);
