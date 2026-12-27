/* The iPhone app's side of the bridge: the methods src/native.js calls, sent on to Swift (Bridge.swift).
   Runs before the page. Swift sets window.__iosDevicesNow to the adapters connected at start. */
(function () {
  'use strict';
  var post = function (m, a) { window.webkit.messageHandlers.obd.postMessage({ m: m, a: a || [] }); };
  var devices = window.__iosDevicesNow || '{"list":[]}';
  var changed = null;
  window.__iosDevices = function (json) {
    var was = devices;
    devices = json;
    if (changed && json !== was) changed();
  };
  window.IOSBridge = {
    devices: function () { return devices; },                 // MFi adapters connected to the phone
    onDevicesChanged: function (fn) { changed = fn; },
    // iOS asks by itself the first time Bluetooth or the local network is used
    askPermission: function () { setTimeout(function () { window.__native.permission(true); }, 0); },
    enableBluetooth: function () {},
    bluetoothSettings: function () { post('pair'); },         // iOS's list of accessories to pair
    wifiSettings: function () {},                             // iOS has no way to open the WiFi list
    appSettings: function () { post('settings'); },
    locationSettings: function () {},
    search: function () { post('search'); },
    stopSearch: function () { post('stopSearch'); },
    connect: function (id, address) { post('connect', [id, address]); },
    write: function (id, text) { post('write', [id, text]); },
    close: function (id) { post('close', [id]); },
    copy: function (text) { post('copy', [String(text)]); return true; },
    share: function (title, text) { post('share', [title, text]); },
    save: function (name, mime, text) {
      post('save', [name, text]);
      return 'แอพ “ไฟล์” > บน iPhone ของฉัน > OBD2 Car Scanner';
    },
    openUrl: function (url) { post('openUrl', [url]); },
    fetch: function (id) { setTimeout(function () { window.__native.fetched(id, null); }, 0); },
    night: function () { return window.matchMedia('(prefers-color-scheme: dark)').matches; },
    bars: function (dark) { post('bars', [dark ? 1 : 0]); },
    immersive: function (on) { post('immersive', [on ? 1 : 0]); }
  };
})();
