(function () {
  'use strict';
  const O = window.OBD;
  const $ = id => document.getElementById(id);
  const h = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('obd.' + key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } },
    set(key, value) { try { localStorage.setItem('obd.' + key, JSON.stringify(value)); } catch (e) { /* storage off */ } },
    remove(key) { try { localStorage.removeItem('obd.' + key); } catch (e) { /* storage off */ } }
  };

  const APP_NAME = 'OBD2 Car Scanner', APP_VERSION = '@@APP_VERSION@@';
  const DEFAULTS = { theme: 'light', dash: 'classic', boost: 'psi', alerts: true, sound: true, coolantMax: 105, voltMin: 12, speedMax: 0, price: 0, fuel: 'auto', reconnect: true, mirror: false, updateUrl: '', device: null, deviceName: '' };
  const cfg = Object.assign({}, DEFAULTS, store.get('settings', {}));
  const saveCfg = () => store.set('settings', cfg);

  /* ---------- vehicles (garage) ---------- */
  const DEFAULT_VEHICLES = [{ id: 'v1', name: 'Revo ปี15', vin: null }, { id: 'v2', name: 'Juke ปี14', vin: null }];
  function vehiclesList() { return store.get('vehicles', null) || DEFAULT_VEHICLES; }
  function saveVehicles(list) { store.set('vehicles', list); }
  const vkey = (base, id) => base + '.' + (id || state.vehicleId);
  // First run with the garage feature: carry any pre-existing flat history/trip data
  // over to the first vehicle, so updating the app doesn't lose anyone's data.
  if (store.get('vehicles', null) == null) {
    const oldHistory = store.get('history', null), oldTrip = store.get('trip', null);
    if (oldHistory != null) store.set('history.v1', oldHistory);
    if (oldTrip != null) store.set('trip.v1', oldTrip);
    saveVehicles(DEFAULT_VEHICLES);
  }
  const startVehicles = vehiclesList();
  let startVehicleId = store.get('activeVehicle', startVehicles[0].id);
  if (!startVehicles.some(v => v.id === startVehicleId)) startVehicleId = startVehicles[0].id;

  const state = {
    link: null, elm: null, car: null, run: 0, retry: 0, demo: false, method: null, tab: 'dash', tool: null, hud: false, wake: null,
    v: {}, volts: [], lowStreak: 0, quiet: false, status: null, newCodes: false, scan: null, scanLive: false, modules: null,
    liveKeys: [], graph: null, points: [], rec: null, lastRec: null, dialog: null, cvt: null, cvtTemp: null,
    vehicleId: startVehicleId,
    realTrip: new O.Trip(store.get('trip.' + startVehicleId, null)), accel: new O.Accel()
  };
  state.trip = state.realTrip;

  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const hasSerial = 'serial' in navigator;
  const hasBle = 'bluetooth' in navigator;
  const framed = window.self !== window.top;
  const native = O.native || null;   // set when running inside the Android or iPhone app
  const iosApp = !!native && native.os === 'ios';

  /* ---------- log ---------- */
  const logLines = [];
  function log(line) {
    logLines.push(new Date().toLocaleTimeString('en-GB') + ' ' + line);
    if (logLines.length > 500) logLines.splice(80, logLines.length - 500);
    if (state.tab === 'settings' && $('logBox').open) renderLog();
  }
  function renderLog() {
    const el = $('logView');
    el.textContent = logLines.join('\n') || 'ยังไม่มีบันทึก (โหมดจำลองไม่เก็บบันทึก)';
    el.scrollTop = el.scrollHeight;
  }
  function flash(button, text) {
    if (button.dataset.was == null) button.dataset.was = button.textContent;
    button.textContent = text;
    clearTimeout(button.flashTimer);
    button.flashTimer = setTimeout(() => { button.textContent = button.dataset.was; delete button.dataset.was; }, 2500);
  }
  async function copyText(text) {
    if (native) { if (!native.copy(text)) throw new Error('copy'); return; }
    await navigator.clipboard.writeText(text);
  }
  async function copyLog(button) {
    const text = [APP_NAME + ' ' + APP_VERSION, ua, 'app=' + (native ? native.os : false) + ' serial=' + hasSerial + ' ble=' + hasBle, ...logLines].join('\n');
    try { await copyText(text); flash(button, 'คัดลอกแล้ว'); }
    catch (e) { showTab('settings'); $('logBox').open = true; $('logView').textContent = text; flash(button, 'กดค้างที่ข้อความเพื่อคัดลอก'); }
  }

  /* ---------- theme, sound, screen ---------- */
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const dark = cfg.theme === 'dark' || (cfg.theme === 'auto' && (native ? native.night() : darkQuery.matches));
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#1b1d21' : '#ffffff';
    if (native) native.bars(dark);
    drawGraph();
    drawVolts();
  }

  let audio = null;
  function unlockAudio() {
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) { audio = null; }
  }
  function beep() {
    if (!audio) return;
    try {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 880;
      g.gain.value = 0.25;
      o.connect(g); g.connect(audio.destination);
      o.start(); o.stop(audio.currentTime + 0.3);
    } catch (e) { /* sound not available */ }
  }

  async function keepAwake() {
    try { if (navigator.wakeLock && (!state.wake || state.wake.released)) state.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* not supported */ }
  }
  function releaseWake() { if (state.wake) { state.wake.release().catch(() => {}); state.wake = null; } }

  /* ---------- navigation ---------- */
  function status(text, kind) { $('statusText').textContent = text; $('status').dataset.state = kind; }
  function notice(text) { $('notice').textContent = text || ''; $('notice').hidden = !text; }
  function banner(text, retry) { $('bannerText').textContent = text || ''; $('banner').hidden = !text; $('btnRetry').hidden = !retry; state.quiet = false; }

  function showTab(name) {
    state.tab = name;
    for (const s of ['dash', 'codes', 'live', 'cvt', 'tools', 'settings']) $('s-' + s).hidden = s !== name;
    if (name !== 'cvt') stopCvt();
    if (name !== 'dash') setFocus(false);
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
    if (name === 'tools') showTool(state.tool);
    if (name === 'live') drawGraph();
    if (name === 'codes') renderHistory();
    if (name === 'settings') renderLog();
    window.scrollTo(0, 0);
  }

  function showTool(name) {
    state.tool = name;
    $('toolMenu').hidden = !!name;
    document.querySelectorAll('.tool').forEach(t => { t.hidden = t.id !== 't-' + name; });
    if (name === 'trip') renderTrip();
    if (name === 'accel') renderAccel();
    if (name === 'battery') renderBattery();
    if (name === 'power') renderPower();
  }

  function refreshPanels() {
    const connected = !!state.link, car = !!state.car;
    $('connectView').hidden = connected;
    $('dashView').hidden = !connected;
    $('btnOff').hidden = !connected;
    $('liveHint').hidden = car;
    $('liveView').hidden = !car;
    $('liveList').hidden = !car;
    $('recBar').hidden = !car && !state.lastRec;
    $('btnRec').disabled = !car;
    $('btnClear').disabled = !(car && state.scanLive);
  }

  // Yes/no question; resolves false if the connection drops while it is open.
  function ask(title, body, okText, danger) {
    return new Promise(resolve => {
      $('mTitle').textContent = title;
      $('mBody').textContent = body;
      $('mYes').textContent = okText;
      $('mYes').className = 'btn primary' + (danger ? ' danger' : '');
      $('modal').hidden = false;
      const done = value => { $('modal').hidden = true; state.dialog = null; resolve(value); };
      state.dialog = done;
      $('mYes').onclick = () => done(true);
      $('mNo').onclick = () => done(false);
    });
  }

  /* ---------- connect ---------- */
  const primaryMethod = native ? 'native' : hasSerial ? 'serial' : hasBle ? 'ble' : null;

  function selectOs(os) {
    document.querySelectorAll('#seg button').forEach(b => b.setAttribute('aria-selected', b.dataset.os === os));
    document.querySelectorAll('.steps').forEach(l => { l.hidden = l.dataset.os !== os; });
  }

  // Phone app: one button to the adapter used last time, or to the search when there is none yet.
  function nativeButtons() {
    $('btnConnect').textContent = cfg.device ? 'เชื่อมต่อ ' + (cfg.deviceName || 'กล่องเดิม') : 'ค้นหากล่อง';
    $('btnAlt').textContent = 'ค้นหากล่อง (บลูทูธ / WiFi)';
    $('btnAlt').hidden = !cfg.device;
  }

  function setupConnectScreen() {
    const alt = $('btnAlt');
    if (native) {
      selectOs(iosApp ? 'iosapp' : 'app');
      $('seg').hidden = true;
      $('btnBtSettings').hidden = false;
      if (iosApp) $('btnBtSettings').textContent = 'จับคู่กล่องบลูทูธใหม่';
      nativeButtons();
      return;
    }
    selectOs(isIOS ? 'ios' : isAndroid ? 'android' : 'pc');
    if (hasSerial && hasBle) { alt.hidden = false; alt.textContent = 'ต่อแบบ BLE (กล่องโหมด BLE+BT)'; }
    else if (hasBle) { alt.hidden = false; alt.textContent = 'ไม่เจอกล่อง? แสดงอุปกรณ์ทั้งหมด'; }
    if (!primaryMethod) {
      $('btnConnect').disabled = true;
      notice(isIOS ? 'เบราว์เซอร์นี้ต่อบลูทูธไม่ได้ เปิดลิงก์ด้วยแอพ Bluefy ตามขั้นตอนข้างล่าง'
        : 'เบราว์เซอร์นี้ต่อบลูทูธไม่ได้ ใช้ Chrome หรือ Edge รุ่นล่าสุด');
    }
    if (framed) notice('หน้านี้เป็นตัวอย่าง ใช้บลูทูธจากตรงนี้ไม่ได้ ลองโหมดจำลองได้ ส่วนการต่อรถจริงให้เปิดไฟล์จากเว็บของคุณเอง');
  }

  function explain(e, method) {
    if (method === 'native') {
      const why = {
        NotFoundError: 'ยังไม่ได้เลือกกล่อง',
        NO_PERMISSION: 'ต้องอนุญาต “อุปกรณ์ใกล้เคียง” ให้แอพก่อน ถ้ากดปฏิเสธไปแล้ว ให้เปิดในตั้งค่าของแอพ',
        BT_OFF: 'เปิดบลูทูธก่อน แล้วกดเชื่อมต่ออีกครั้ง',
        NOT_CONNECTED: 'iPhone ยังไม่ได้ต่อกับกล่อง ไปที่ ตั้งค่า > Bluetooth แล้วแตะชื่อกล่องให้ขึ้นว่าเชื่อมต่อแล้ว',
        NO_SESSION: 'เปิดช่องคุยกับกล่องไม่ได้ ปิดแอพ OBD อื่นให้หมด แล้วถอดกล่องเสียบใหม่',
        NO_CHANNEL: 'เจออุปกรณ์แล้วแต่ส่งข้อมูลไม่ได้ ถ้าเป็น vLinker FS ให้จับคู่ในตั้งค่า Bluetooth แทน'
      }[(e && (e.name === 'NotFoundError' ? e.name : e.message)) || ''];
      if (why) return why;
      if (iosApp) {
        return picked && picked.address.startsWith('wifi:')
          ? 'ต่อกล่อง WiFi ไม่ได้ เช็คว่า iPhone ต่อ WiFi ของกล่องอยู่ บิดกุญแจ ON และอนุญาต “เครือข่ายในพื้นที่” (Local Network) ให้แอพ'
          : 'ต่อกล่องไม่ได้ เช็คว่าเสียบแน่น บิดกุญแจ ON กดปุ่มบนกล่อง และปิดแอพ OBD อื่นที่ต่อกล่องอยู่';
      }
      if (picked && picked.address.startsWith('wifi:')) return 'ต่อกล่อง WiFi ไม่ได้ เช็คว่ามือถือต่อ WiFi ของกล่องอยู่ และบิดกุญแจ ON';
      return 'ต่อกล่องไม่ได้ เช็คว่าเสียบแน่น บิดกุญแจ ON กดปุ่มบนกล่อง และปิดแอพ OBD อื่นที่ต่อกล่องอยู่';
    }
    if (e && e.name === 'NotFoundError') {
      return method === 'serial'
        ? 'ยังไม่ได้เลือกกล่อง ถ้าไม่มีในรายการ ให้จับคู่ “vLinker FS” ในตั้งค่า Bluetooth ของเครื่องก่อน'
        : 'ยังไม่ได้เลือกกล่อง ถ้าไม่มีในรายการ กดปุ่มบนกล่อง แล้วเช็คว่าเป็นโหมด BLE+BT';
    }
    if (e && e.name === 'SecurityError') return 'หน้านี้ใช้บลูทูธไม่ได้ ต้องเปิดจากเว็บ https ของคุณเอง';
    if (e && e.message === 'NO_CHANNEL') return 'เจออุปกรณ์แล้วแต่ส่งข้อมูลไม่ได้ กดคัดลอกบันทึกข้างล่างแล้วส่งให้คนแก้แอพ';
    return 'ต่อไม่สำเร็จ: ' + ((e && e.message) || e);
  }

  // Phone apps only. `picked` is the adapter being tried; it is remembered once it has answered.
  let picked = null;
  const looksObd = d => d.kind === 'wifi' || /v-?link|obd|vgate|elm|icar/i.test(d.name);

  // Paired adapters at once, then whatever a search over Bluetooth and WiFi turns up. Resolves with the one tapped.
  function findDevice() {
    return new Promise((resolve, reject) => {
      const found = new Map(), list = $('pickList'), hints = $('pHints');
      let open = true, run = 0, watch = 0;
      const done = device => {
        if (!open) return;
        open = false;
        clearInterval(watch);
        native.onDevicesChanged(null);
        native.stopSearch();
        $('picker').hidden = true;
        state.dialog = null;
        if (device) resolve(device);
        else reject(Object.assign(new Error('cancel'), { name: 'NotFoundError' }));
      };
      const busy = (on, text) => {
        $('pState').classList.toggle('busy', on);
        $('pStateText').textContent = text;
        $('pAgain').disabled = on;
      };
      const render = () => {
        const rank = d => (looksObd(d) ? 0 : 2) + (d.kind === 'bt' || d.kind === 'ble' ? 1 : 0);
        list.textContent = '';
        for (const d of [...found.values()].sort((a, b) => rank(a) - rank(b))) {
          const item = h('button', 'btn item');
          const where = d.kind === 'wifi' ? 'WiFi ' + d.address.slice(5)
            : d.kind === 'bt' ? 'บลูทูธ เจอใหม่' : d.kind === 'ble' ? 'บลูทูธ BLE' : 'บลูทูธ จับคู่แล้ว';
          const text = h('div');
          text.append(h('b', '', d.name), h('span', '', where + (looksObd(d) && d.kind !== 'wifi' ? ' · น่าจะเป็นกล่อง OBD' : '')));
          item.append(text, h('em', '', 'เชื่อมต่อ'));
          item.onclick = () => done(d);
          list.append(item);
        }
      };
      const add = d => { if (!found.has(d.address)) { found.set(d.address, d); render(); } };
      const hint = (text, label, act) => {
        const line = h('p', 'hint', text);
        if (label) {
          const button = h('button', 'btn small', label);
          button.onclick = act;
          line.append(' ', button);
        }
        hints.append(line);
      };
      // iOS: an MFi adapter shows up only once paired, and iOS will not open the Bluetooth or WiFi lists for an app.
      const adviseIos = (summary, all) => {
        if (summary.bluetooth === 'OFF') hint('บลูทูธปิดอยู่ เปิดที่ ตั้งค่า > Bluetooth');
        else if (summary.bluetooth === 'PERMISSION') hint('ต้องอนุญาตบลูทูธให้แอพก่อน', 'เปิดตั้งค่าแอพ', () => native.appSettings());
        if (all.some(d => d.kind === 'paired' || d.kind === 'wifi')) return;
        hint('กล่องบลูทูธอย่าง vLinker FS ต้องจับคู่กับ iPhone ก่อน เสียบกล่อง บิดกุญแจ ON แล้วกดปุ่มบนกล่อง', 'จับคู่', () => native.bluetoothSettings());
        hint('ใช้กล่องแบบ WiFi? ไปต่อ WiFi ของกล่องใน ตั้งค่า > Wi-Fi แล้วกลับมาค้นหาอีกครั้ง');
      };
      const advise = summary => {
        const all = [...found.values()];
        if (iosApp) return adviseIos(summary, all);
        if (summary.bluetooth === 'OFF') hint('บลูทูธปิดอยู่', 'เปิดบลูทูธ', () => native.enableBluetooth());
        else if (summary.bluetooth === 'PERMISSION') hint('จะค้นกล่องใหม่ได้ ต้องอนุญาต “อุปกรณ์ใกล้เคียง” และ “ตำแหน่ง” แบบแม่นยำ ในตั้งค่าของแอพ');
        else if (summary.bluetooth === 'LOCATION_OFF') hint('Android ให้ค้นบลูทูธได้เมื่อเปิดตำแหน่ง (GPS)', 'เปิดตำแหน่ง', () => native.locationSettings());
        else if (summary.bluetooth === 'FAILED') hint('มือถือไม่เริ่มค้นบลูทูธ ลองปิดแล้วเปิดบลูทูธใหม่', 'ตั้งค่า Bluetooth', () => native.bluetoothSettings());
        if (!all.some(looksObd)) hint((all.length ? 'ไม่เจอกล่อง? ' : '') + 'เสียบกล่อง บิดกุญแจ ON กดปุ่มบนกล่อง แล้วค้นหาอีกครั้ง');
        if (!all.some(d => d.kind === 'wifi')) hint('ใช้กล่องแบบ WiFi? ต่อ WiFi ของกล่องก่อน แล้วค้นหาอีกครั้ง', 'ตั้งค่า WiFi', () => native.wifiSettings());
      };
      const search = async () => {
        const mine = ++run;
        clearInterval(watch);
        found.clear(); render();
        hints.textContent = '';
        busy(true, 'กำลังค้นหา บลูทูธ + WiFi…');
        const paired = native.devices();
        (paired.list || []).forEach(d => add({ name: d.name, address: d.address, kind: 'paired' }));
        const summary = await native.search(d => { if (mine === run && open) add(d); });
        if (mine !== run || !open) return;
        busy(false, found.size ? 'แตะกล่องที่ต้องการเชื่อมต่อ' : 'ไม่เจอกล่อง');
        advise(summary);
        // search again by itself once Bluetooth has been switched on (an iPhone app cannot watch for that)
        if (summary.bluetooth === 'OFF' && !iosApp) {
          watch = setInterval(() => { if (native.devices().error !== 'OFF') search(); }, 1500);
        }
      };
      const manual = $('pManual');
      manual.hidden = true;
      $('pIp').value = cfg.device && cfg.device.startsWith('wifi:') ? cfg.device.slice(5) : '192.168.0.10:35000';
      $('pManualBtn').onclick = () => { manual.hidden = !manual.hidden; };
      $('pIpGo').onclick = () => {
        const place = $('pIp').value.trim(), m = /^(\d{1,3}\.){3}\d{1,3}:(\d{1,5})$/.exec(place);
        if (!m || +m[2] > 65535) { busy(false, 'ใส่แบบ 192.168.0.10:35000'); return; }
        done({ name: 'กล่อง WiFi ' + place, address: 'wifi:' + place, kind: 'wifi' });
      };
      $('pAgain').onclick = search;
      $('pNo').onclick = () => done(null);
      state.dialog = () => done(null);
      $('picker').hidden = false;
      native.onDevicesChanged(() => { if (open) search(); });
      if (native.devices().error === 'OFF') native.enableBluetooth();
      search();
    });
  }

  async function pickDevice(choose) {
    if (cfg.device && !choose) {
      if (cfg.device.startsWith('wifi:')) return { name: cfg.deviceName || cfg.device, address: cfg.device, kind: 'wifi' };
      if (cfg.device.startsWith('ble:')) return { name: cfg.deviceName || cfg.device, address: cfg.device, kind: 'ble' };
      let paired = native.devices();
      if (paired.error === 'PERMISSION') {
        if (!(await native.askPermission('connect'))) throw new Error('NO_PERMISSION');
        paired = native.devices();
      }
      if (paired.error === 'OFF') { native.enableBluetooth(); throw new Error('BT_OFF'); }
      const still = (paired.list || []).find(d => d.address === cfg.device);
      if (still) return { name: still.name, address: still.address, kind: 'paired' };
    }
    await native.askPermission('search');   // whatever the answer, paired adapters and WiFi ones may still work
    return findDevice();
  }

  async function openNative(choose) {
    picked = null;
    const device = picked = await pickDevice(choose);
    status('กำลังต่อ ' + device.name + '…', 'busy');
    if (device.kind === 'bt') notice('ถ้าขึ้นหน้าต่างจับคู่ ให้กดตกลง (ถ้าถามรหัส ใส่ 1234 หรือ 0000)');
    const link = await native.open({ log, device, timeout: device.kind === 'bt' ? 90000 : 45000 });
    notice('');
    return link;
  }

  function resetSession() {
    state.v = {}; state.volts = []; state.lowStreak = 0; state.status = null; state.newCodes = false;
    state.modules = null; state.scanLive = false; state.liveKeys = []; state.points = [];
    state.accel.reset();
    showRpm(null); showSpeed(null); buildCards();
    $('milNote').hidden = true;
    $('modules').textContent = ''; $('modMsg').hidden = true;
    $('infoList').hidden = true; $('liveList').textContent = '';
    state.cvt = null; state.cvtTemp = null; state.cleared = null;
    $('cvtResult').hidden = true; $('cvtTip').hidden = false; $('cvtRawBox').hidden = true; message('cvtMsg', ''); message('cvtClearMsg', '');
    fillGauges();
  }

  // A tap by the user takes over from an automatic reconnect that is still running.
  let attempt = 0, manual = false;
  async function connect(method, showAll, reopen) {
    if (manual) return false;
    if (!reopen) { manual = true; state.retry++; notice(''); }
    const mine = ++attempt;
    status(reopen ? 'กำลังต่อใหม่…' : 'กำลังเลือกกล่อง…', 'busy');
    let link = null;
    try {
      if (!reopen && state.link) await disconnect();
      link = reopen ? await reopen()
        : method === 'native' ? await openNative(showAll)
        : method === 'serial' ? await O.openSerial({ log })
        : method === 'ble' ? await O.openBle({ log, showAll })
        : O.demoLink();
      if (mine !== attempt) { await link.close().catch(() => {}); return false; }
      if (state.link) await disconnect();
      state.link = link;
      state.method = method;
      state.demo = method === 'demo';
      state.trip = state.demo ? new O.Trip() : state.realTrip;
      link.onClose(() => { if (state.link === link) lost(); });
      state.elm = new O.Elm(link, state.demo ? null : log);
      status('กำลังตั้งค่ากล่อง…', 'busy');
      await O.initAdapter(state.elm);
      if (state.link !== link) return false;
      if (method === 'native' && !reopen) {
        cfg.device = picked.address;
        cfg.deviceName = picked.name;
        saveCfg();
        nativeButtons();
      }
      resetSession();
      refreshPanels();
      if (!reopen) showTab('dash');
      keepAwake();
      await talkToCar();
      return true;
    } catch (e) {
      log('ต่อไม่สำเร็จ: ' + (e.name || '') + ' ' + e.message);
      if (mine !== attempt) return false;
      if (!link) {
        status('ยังไม่ได้ต่อ', 'off');
        if (!reopen) notice(explain(e, method));
      } else if (state.link === link) {
        await disconnect();
        if (!reopen) notice('กล่องไม่ตอบ ถอดแล้วเสียบกล่องใหม่ จากนั้นกดเชื่อมต่ออีกครั้ง ถ้าใช้คอมให้ลองเลือกพอร์ตอื่น');
      }
      return false;
    } finally {
      if (!reopen) manual = false;
    }
  }

  async function talkToCar() {
    const elm = state.elm;
    state.run++;
    state.car = null;
    banner('');
    status('กำลังคุยกับรถ…', 'busy');
    let car;
    try { car = await O.connectVehicle(elm); } catch (e) { car = { ok: false, reason: e.message }; }
    if (state.elm !== elm) return;
    if (!car.ok) {
      status('ต่อกล่องแล้ว รถยังไม่ตอบ', 'busy');
      banner('รถยังไม่ตอบ บิดกุญแจ ON หรือสตาร์ท แล้วกดลองใหม่' + (car.reason ? ' (' + car.reason + ')' : ''), true);
      refreshPanels();
      pollVoltOnly(state.run);
      return;
    }
    state.car = car;
    // Read the VIN in the background so it doesn't delay the dashboard; bind it to a
    // saved vehicle (or save it against the active one) whenever it comes back.
    elm.exclusive(send => send('0902', 8000)).then(raw => {
      if (state.elm !== elm) return;
      const vin = O.parseVin(raw);
      if (vin) bindVin(vin);
    }).catch(() => {});
    status(state.demo ? 'โหมดจำลอง' : 'ต่อรถแล้ว', state.demo ? 'demo' : 'on');
    buildCards();
    buildLiveList();
    refreshPanels();
    const st = O.parseStatus(await elm.cmd('0101', 8000).catch(() => ''));
    if (state.elm !== elm) return;
    noteStatus(st);
    poll(++state.run);
  }

  // With the engine computer silent the adapter can still measure the battery.
  async function pollVoltOnly(run) {
    const elm = state.elm;
    while (run === state.run && state.elm === elm) {
      try {
        const v = O.parseVolt(await elm.cmd('ATRV'));
        if (run !== state.run) return;
        apply('volt', v);
      } catch (e) {
        if (run === state.run) lost();
        return;
      }
      await O.sleep(1000);
    }
  }

  async function disconnect() {
    const link = state.link;
    state.run++;
    state.link = state.elm = state.car = null;
    state.scanLive = false;
    stopRecording();
    saveTrip();
    state.trip.last = state.trip.lastRate = null;
    if (cvtRun) { cvtRun.stop = true; cvtRun = null; cvtButton(false); cvtStamp(false); }
    state.cvtTemp = null;
    if (state.dialog) state.dialog(false);
    setFocus(false);
    closeHud();
    releaseWake();
    $('alerts').hidden = true;
    status('ยังไม่ได้ต่อ', 'off');
    refreshPanels();
    if (link) await link.close().catch(() => {});
  }

  async function lost() {
    if (!state.link) return;
    log('การเชื่อมต่อหลุด');
    const reopen = state.link.reopen, method = state.method;
    await disconnect();
    showTab('dash');
    if (cfg.reconnect && reopen) return retryConnect(method, reopen);
    notice('การเชื่อมต่อหลุด เช็คว่ากล่องยังเสียบแน่น แล้วกดเชื่อมต่อใหม่');
  }

  async function retryConnect(method, reopen) {
    const token = ++state.retry;
    for (let i = 1; i <= 3; i++) {
      notice('การเชื่อมต่อหลุด กำลังต่อใหม่ (' + i + '/3)…');
      status('กำลังต่อใหม่…', 'busy');
      await O.sleep(i * 1200);
      if (token !== state.retry) return;
      if (await connect(method, false, reopen)) { notice(''); return; }
      if (token !== state.retry) return;
    }
    status('ยังไม่ได้ต่อ', 'off');
    notice('การเชื่อมต่อหลุด และต่อใหม่ไม่สำเร็จ เช็คว่ากล่องยังเสียบแน่น แล้วกดเชื่อมต่อ');
  }

  /* ---------- live data ---------- */
  const CARDS = [
    { key: 'coolant', pids: ['05'], label: 'น้ำหล่อเย็น', unit: '°C', bad: v => v >= cfg.coolantMax },
    { key: 'volt', pids: [], label: 'แบตเตอรี่', unit: 'V', digits: 1, bad: v => v < 11.8 },
    { key: 'boost', pids: ['0B'], label: 'บูสต์', unit: 'psi', digits: 1 },
    { key: 'load', pids: ['04'], label: 'โหลดเครื่อง', unit: '%' },
    { key: 'pedal', pids: ['49', '11'], label: 'คันเร่ง', unit: '%' },
    { key: 'iat', pids: ['0F'], label: 'อุณหภูมิไอดี', unit: '°C' },
    { key: 'oil', pids: ['5C'], label: 'น้ำมันเครื่อง', unit: '°C' },
    { key: 'fuel', pids: ['2F'], label: 'น้ำมันในถัง', unit: '%' }
  ];
  const BOOST = { psi: [0.145038, 1], bar: [0.01, 2], kPa: [1, 0] };

  function buildCards() {
    const box = $('cards'), supported = state.car ? state.car.supported : new Set();
    box.textContent = '';
    for (const c of CARDS) {
      c.pid = c.pids.find(p => supported.has(p)) || null;
      if (c.pids.length && !c.pid) continue;
      if (c.key === 'boost') { c.unit = cfg.boost; c.digits = BOOST[cfg.boost][1]; }
      const el = h('div', 'card');
      el.id = 'c-' + c.key;
      const num = h('div', 'num');
      num.append(h('span', '', '--'), h('small', '', c.unit));
      el.append(h('div', 'lab', c.label), num);
      box.appendChild(el);
      showCard(c);
    }
  }

  function showCard(c) {
    const el = $('c-' + c.key);
    if (!el) return;
    let value = state.v[c.key === 'volt' ? 'volt' : c.pid];
    if (c.key === 'boost' && value != null) value = (value - (state.v['33'] == null ? 101 : state.v['33'])) * BOOST[cfg.boost][0];
    el.querySelector('span').textContent = value == null ? '--' : value.toFixed(c.digits || 0);
    el.classList.toggle('bad', value != null && !!c.bad && c.bad(value));
  }

  /* ---------- dashboard styles ---------- */
  let gauges = null;
  const GAUGE_KEYS = { '0D': 'speed', '0C': 'rpm', '05': 'temp', volt: 'volt' };
  function fillGauges() {
    if (gauges) for (const [key, name] of Object.entries(GAUGE_KEYS)) gauges.set(name, state.v[key] == null ? null : state.v[key]);
  }
  function applyDash() {
    const style = window.OBDDash.STYLES.includes(cfg.dash) ? cfg.dash : DEFAULTS.dash;
    $('dashView').dataset.dash = style;
    $('dashDigital').hidden = style !== 'digital';
    $('dashGauge').parentNode.hidden = style === 'digital';
    gauges = window.OBDDash.create($('dashGauge'), style, { coolantMax: cfg.coolantMax });
    fillGauges();
  }
  // Only the dashboard, as large as the screen allows: for a phone on a car mount.
  function setFocus(on) {
    if (on === document.body.classList.contains('focus')) return;
    document.body.classList.toggle('focus', on);
    $('btnFocusOff').hidden = !on;
    if (native) native.immersive(on);
    else if (on && document.documentElement.requestFullscreen && !framed) document.documentElement.requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (on) keepAwake();
    window.scrollTo(0, 0);
  }

  function showRpm(v) {
    const text = v == null ? '--' : String(Math.round(v));
    $('v-rpm').textContent = $('hudRpm').textContent = text;
    const fill = $('rpmFill');
    fill.style.width = Math.min(100, (v || 0) / 60) + '%';
    fill.classList.toggle('hot', v > 4500);
  }
  function showSpeed(v) { $('v-speed').textContent = $('hudSpeed').textContent = v == null ? '--' : String(Math.round(v)); }

  const metaFor = key => (key === 'volt' ? { name: 'แบตเตอรี่ (ที่ช่อง OBD)', unit: 'V', d: 1 } : O.PIDS[key]);
  const fmt = (key, v) => (v == null ? '--' : v.toFixed(metaFor(key).d));

  // Where fuel consumption can come from on this car, if anywhere.
  function fuelSource() {
    if (!state.car) return null;
    if (state.car.supported.has('5E')) return '5E';
    const petrol = cfg.fuel === 'petrol' || (cfg.fuel === 'auto' && state.car.fuelType === 1);
    return petrol && state.car.supported.has('10') ? '10' : null;
  }

  function apply(key, value) {
    const t = Date.now();
    state.v[key] = value;
    if (gauges && GAUGE_KEYS[key]) gauges.set(GAUGE_KEYS[key], value);
    if (key === '0D') {
      showSpeed(value);
      state.trip.speed(t, value);
      if (state.tool === 'accel') { state.accel.add(t, value); renderAccel(); }
      if (state.tool === 'trip') renderTrip();
    }
    if (key === '0C') { showRpm(value); if (value != null) state.trip.rpm(value); if (state.tool === 'power') renderPower(); }
    if (key === '10' && state.tool === 'power') renderPower();
    if (key === '05') $('hudTemp').textContent = value == null ? '--' : String(Math.round(value));
    if (key === '5E') state.trip.fuel(t, value);
    if (key === '10' && fuelSource() === '10') state.trip.fuel(t, value == null ? null : O.litersPerHour(value));
    if (key === 'volt') {
      state.lowStreak = value != null && value < cfg.voltMin && state.v['0C'] > 400 ? state.lowStreak + 1 : 0;
      if (value != null) { state.volts.push(value); if (state.volts.length > 120) state.volts.shift(); }
      if (state.tool === 'battery') renderBattery();
    }
    for (const c of CARDS) if ((c.key === 'volt' && key === 'volt') || c.pid === key) showCard(c);
    const row = $('l-' + key);
    if (row) row.querySelector('b').textContent = fmt(key, value);
    if (key === state.graph && value != null) {
      state.points.push(value);
      if (state.points.length > 150) state.points.shift();
      drawGraph();
    }
  }

  // What to ask for on this pass, depending on what is on screen.
  function plan(n) {
    const sup = state.car.supported, keys = [];
    const want = key => { if (key === 'volt' || (key && sup.has(key))) keys.push(key); };
    const view = state.hud ? 'hud' : state.tab === 'tools' ? state.tool : state.tab;
    want('0D');
    if (view === 'accel' && !state.rec) return keys.length ? keys : ['volt'];
    if (view === 'dash') {
      want('0C');
      const slow = CARDS.filter(c => c.key === 'volt' || c.pid).map(c => (c.key === 'volt' ? 'volt' : c.pid));
      keys.push(slow[n % slow.length]);
    } else if (view === 'hud') {
      want('0C');
      if (n % 4 === 0) want('05');
    } else if (view === 'battery') {
      keys.push('volt');
      if (n % 3 === 0) want('0C');
    } else if (view === 'power') {
      want('0C'); want('10');
    }
    if (view === 'live' || state.rec) {
      const list = state.liveKeys;
      keys.push(list[(2 * n) % list.length], list[(2 * n + 1) % list.length]);
      if (state.graph) keys.push(state.graph);
    }
    // kept fresh on every screen, for the alerts and the trip meter
    if (n % 9 === 1) want('05');
    if (n % 9 === 4) keys.push('volt');
    if (n % 9 === 7) want('0C');
    const fuel = fuelSource();
    if (fuel && n % 3 === 2) keys.push(fuel);
    return keys.length ? [...new Set(keys)] : ['volt'];
  }

  async function read(key) {
    if (key === 'volt') return O.parseVolt(await state.elm.cmd('ATRV'));
    return O.readPid(state.elm, state.car, key);
  }

  function silentBanner(on) {
    if (on && !state.quiet) { banner('รถไม่ตอบ กุญแจดับอยู่หรือเปล่า'); state.quiet = true; }
    else if (!on && state.quiet) banner('');
  }

  async function poll(run) {
    let n = 0, errors = 0, silent = 0, statusAt = Date.now(), savedAt = Date.now();
    while (run === state.run) {
      const elm = state.elm;
      try {
        // Nothing from the car for a while (key off): leave its network alone,
        // watch the battery through the adapter and only knock now and then.
        const asleep = silent >= 6;
        if (asleep) await O.sleep(1500);
        if (run !== state.run) return;
        if (state.car.supported.has('33') && state.v['33'] == null) apply('33', await read('33'));
        const probe = state.car.supported.has('0C') ? '0C' : '0D';
        for (const key of asleep ? (n % 3 === 0 ? [probe, 'volt'] : ['volt']) : plan(n)) {
          const v = await read(key);
          if (run !== state.run) return;
          if (key !== 'volt') silent = v == null ? silent + 1 : 0;
          apply(key, v);
        }
        if (!asleep && Date.now() - statusAt > 30000) {
          statusAt = Date.now();
          const st = O.parseStatus(await elm.cmd('0101'));
          if (run !== state.run) return;
          if (st) noteStatus(st);
        }
        if (Date.now() - savedAt > 10000) { savedAt = Date.now(); saveTrip(); }
        checkAlerts();
        if (silent >= 6) silentBanner(true); else if (silent === 0) silentBanner(false);
        errors = 0;
        n++;
      } catch (e) {
        if (run !== state.run) return;
        if (++errors >= 3) {
          const alive = await elm.cmd('ATRV', 4000).then(() => true, () => false);
          if (run !== state.run) return;
          if (!alive) { lost(); return; }
          errors = 0;
          silentBanner(true);
        }
      }
      await O.sleep(state.demo ? 120 : 5);
    }
  }

  /* ---------- alerts ---------- */
  let lastAlerts = '', beepAt = 0;
  function checkAlerts() {
    const list = O.findAlerts({ coolant: state.v['05'], volt: state.v.volt, lowStreak: state.lowStreak, speed: state.v['0D'], cvt: state.cvtTemp }, cfg);
    if (cfg.alerts && state.newCodes) list.push({ id: 'codes', text: 'มีโค้ดใหม่ขึ้น ดูที่แท็บเช็คโค้ด' });
    const text = list.map(a => a.text).join(' · ');
    $('alerts').hidden = !list.length;
    $('alerts').textContent = $('hudAlert').textContent = text;
    const ids = list.map(a => a.id).join();
    if (list.length && cfg.sound && (ids !== lastAlerts || Date.now() - beepAt > 15000)) {
      beep();
      if (navigator.vibrate) navigator.vibrate(200);
      beepAt = Date.now();
    }
    lastAlerts = ids;
  }

  function noteStatus(st) {
    if (!st) return;
    if (state.status && st.count > state.status.count) state.newCodes = true;
    state.status = st;
    const show = st.mil || st.count > 0;
    $('milNote').hidden = !show;
    if (show) $('milNoteText').textContent = (st.mil ? 'ไฟเครื่องยนต์ติดอยู่' : 'มีโค้ดค้างในกล่อง') + (st.count ? ' · ' + st.count + ' โค้ด' : '');
  }

  /* ---------- fault codes ---------- */
  let dbPromise = null;
  function loadDb() {
    if (!dbPromise) {
      dbPromise = (async () => {
        const b64 = $('codesDb').textContent.trim();
        if (!b64 || !window.DecompressionStream) return null;
        const packed = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
        return O.parseDb(await new Response(stream).text());
      })().catch(e => { log('เปิดคลังโค้ดไม่ได้: ' + e.message); return null; });
    }
    return dbPromise;
  }

  const message = (id, text) => { $(id).textContent = text || ''; $(id).hidden = !text; };

  function codeCard(code, badges, db, note, info) {
    const d = info || O.dtcInfo(code, db);
    const card = h('article', 'code-card');
    const head = h('div', 'code-head');
    head.append(h('b', 'code', code));
    for (const [text, cls] of badges) head.append(h('span', 'badge ' + cls, text));
    card.append(head, h('div', 'title', d.title));
    if (d.thai && d.en) card.append(h('div', 'en', d.en));
    card.append(h('div', 'en', d.group + (note ? ' · ' + note : '')));
    if (d.sev) card.append(h('div', 'sev sev' + d.sev, d.sevText));
    if (d.causes.length) {
      const details = h('details'), list = h('ul');
      details.append(h('summary', '', d.thai ? 'สาเหตุที่พบบ่อย' : 'สาเหตุที่พบบ่อย (อังกฤษ)'), list);
      d.causes.forEach(c => list.append(h('li', '', c)));
      card.append(details);
    }
    const a = h('a', '', 'ค้นหาใน Google');
    a.target = '_blank';
    a.rel = 'noopener';
    a.href = 'https://www.google.com/search?q=' + encodeURIComponent('OBD ' + code);
    card.append(a);
    return card;
  }

  const allCodes = s => [...new Set([...s.stored, ...s.pending, ...(s.permanent || [])])];
  const pidText = (pid, v) => v.toFixed(O.PIDS[pid].d) + ' ' + O.PIDS[pid].unit;

  // Fault codes grouped into confirmed / pending / permanent-only sections (same
  // wording as buildReport's text report) instead of one merged list. A code that's
  // both stored and permanent shows once, under "confirmed", with an extra badge.
  function renderCodeGroups(container, stored, pending, permanent, db, infoFor) {
    container.textContent = '';
    const permSet = new Set(permanent || []);
    const pendingOnly = pending.filter(c => !stored.includes(c));
    const permOnly = (permanent || []).filter(c => !stored.includes(c) && !pendingOnly.includes(c));
    const groups = [
      ['โค้ดยืนยันแล้ว', stored, c => (permSet.has(c) ? [['ยืนยันแล้ว', 'bad'], ['ถาวร', '']] : [['ยืนยันแล้ว', 'bad']])],
      ['โค้ดรอยืนยัน', pendingOnly, c => (permSet.has(c) ? [['รอยืนยัน', 'warn'], ['ถาวร', '']] : [['รอยืนยัน', 'warn']])],
      ['โค้ดถาวร', permOnly, () => [['ถาวร', '']]]
    ];
    for (const [title, codes, badgesFor] of groups) {
      if (!codes.length) continue;
      const head = h('div', 'block-title', title + ' · ' + codes.length);
      head.style.marginTop = '14px';
      container.append(head);
      for (const code of codes) container.append(codeCard(code, badgesFor(code), db, '', infoFor ? infoFor(code, db) : undefined));
    }
  }

  function renderScan(scan, db, past) {
    const codes = allCodes(scan), mil = $('mil');
    const lit = !!(scan.status && scan.status.mil);
    mil.classList.toggle('on', lit);
    mil.classList.toggle('ok', !lit && !codes.length);
    $('milText').textContent = !scan.status ? 'ผลการสแกน' : lit ? 'ไฟเครื่องยนต์: ติด' : 'ไฟเครื่องยนต์: ดับ';
    const mine = activeVehicle();
    $('milSub').textContent = (codes.length ? 'พบโค้ด ' + codes.length + ' ตัว' : 'ไม่พบโค้ดเสียของเครื่องยนต์')
      + (past ? ' · ประวัติ ' + new Date(scan.time).toLocaleString('th-TH') : scan.vin ? ' · ' + scan.vin : '')
      + (!past && mine ? ' · ' + mine.name : '');

    renderCodeGroups($('codeList'), scan.stored, scan.pending, scan.permanent, db);

    const extra = $('scanExtra');
    extra.textContent = '';
    if (scan.freeze) {
      const panel = h('div', 'panel'), dl = h('dl', 'kv');
      panel.id = 'freeze';
      panel.append(h('div', 'block-title', 'ข้อมูลตอนเกิดปัญหา · ' + scan.freeze.code), dl);
      for (const { pid, v } of scan.freeze.values) dl.append(h('dt', '', O.PIDS[pid].name), h('dd', '', pidText(pid, v)));
      extra.append(panel);
    }
    if (scan.readiness && scan.readiness.monitors.length) {
      const panel = h('div', 'panel'), ul = h('ul', 'lines'), waiting = scan.readiness.monitors.filter(m => !m.ready).length;
      panel.id = 'ready';
      const title = h('div', 'block-title');
      title.append(h('span', '', 'ความพร้อมระบบตรวจตัวเอง'), h('span', 'badge ' + (waiting ? 'warn' : 'ok'), waiting ? 'ยังไม่พร้อม ' + waiting : 'พร้อมครบ'));
      panel.append(title, ul);
      for (const m of scan.readiness.monitors) {
        const li = h('li');
        li.append(h('span', '', m.name), h('span', 'badge ' + (m.ready ? 'ok' : 'warn'), m.ready ? 'พร้อม' : 'ยังไม่พร้อม'));
        ul.append(li);
      }
      panel.append(h('p', 'hint', 'หลังลบโค้ดหรือถอดแบต ต้องขับสักระยะ ระบบจึงจะกลับมาพร้อมครบ'));
      extra.append(panel);
    }
    if (scan.permanent && scan.permanent.length) extra.append(h('p', 'hint', 'โค้ดถาวรลบด้วยเครื่องสแกนไม่ได้ จะหายเองเมื่อรถตรวจแล้วผ่านหลังซ่อม'));
    $('scanActions').hidden = false;
    $('reportBox').hidden = true;
    state.scan = scan;
    state.scanLive = !past;
    $('btnClear').disabled = !(state.car && state.scanLive);
  }

  async function scanCodes() {
    const elm = state.elm, car = state.car;
    if (!elm || !car) {
      message('codeMsg', elm ? 'ยังคุยกับรถไม่ได้ ไปที่หน้าปัดแล้วกด “ลองใหม่”' : 'ต่อกล่องก่อน (แท็บหน้าปัด) แล้วค่อยสแกน');
      return false;
    }
    $('btnScan').disabled = true;
    message('codeMsg', 'กำลังอ่านกล่องเครื่องยนต์…');
    try {
      const scan = await elm.exclusive(send => O.scanEngine(send, car));
      const db = await loadDb();
      if (state.elm !== elm) { message('codeMsg', ''); return false; }
      renderScan(scan, db, false);
      state.newCodes = false;
      state.status = null;
      noteStatus(scan.status);
      message('codeMsg', '');
      if (scan.vin) bindVin(scan.vin);
      if (!state.demo) saveHistory(scan);
      return true;
    } catch (e) {
      message('codeMsg', 'อ่านโค้ดไม่สำเร็จ ลองอีกครั้ง');
      return false;
    } finally {
      $('btnScan').disabled = false;
    }
  }

  async function clearCodes() {
    const elm = state.elm;
    if (!elm || !state.car) return;
    const yes = await ask('ลบโค้ดเสียทั้งหมด?',
      'จดโค้ดหรือแชร์รายงานไว้ก่อน ข้อมูลตอนเกิดปัญหาและความพร้อมระบบจะถูกรีเซ็ต ถ้ายังไม่ได้ซ่อม ไฟจะกลับมาติดอีก\nควรบิดกุญแจ ON โดยไม่สตาร์ท', 'ลบเลย', true);
    if (!yes || state.elm !== elm) return;
    $('btnClear').disabled = true;
    const result = await elm.exclusive(async send => {
      if (!state.demo && O.decodePid(await send('010D').catch(() => ''), '0D') > 0) return 'moving';
      message('codeMsg', 'กำลังลบ…');
      const msgs = O.toMessages(await send('04', 10000).catch(() => ''));
      if (msgs.some(m => m.startsWith('44'))) return 'done';
      return msgs.some(m => m.startsWith('7F04')) ? 'refused' : 'unknown';
    });
    if (result === 'done') {
      await O.sleep(state.demo ? 100 : 1500);
      if (!(await scanCodes())) return;
      message('codeMsg', allCodes(state.scan).length ? 'ลบแล้ว แต่ยังมีโค้ดค้าง (โค้ดถาวร หรือปัญหายังอยู่)' : 'ลบแล้ว ไม่มีโค้ดค้าง');
      return;
    }
    message('codeMsg', result === 'moving' ? 'จอดรถก่อน แล้วค่อยลบโค้ด'
      : result === 'refused' ? 'รถไม่ยอมให้ลบ ลองบิดกุญแจ ON โดยไม่สตาร์ท แล้วลบใหม่'
      : 'ยังไม่ยืนยันว่าลบสำเร็จ กด “สแกนโค้ดเครื่องยนต์” เช็คอีกครั้ง');
    $('btnClear').disabled = false;
  }

  /* ---------- other modules ---------- */
  function renderModules(results, db) {
    const box = $('modules');
    box.textContent = '';
    const answered = results.filter(m => m.answered);
    const total = results.reduce((n, m) => n + m.dtcs.length, 0);
    message('modMsg', answered.length ? 'ตอบ ' + answered.length + ' กล่อง · พบโค้ด ' + total + ' ตัว'
      : 'ไม่มีกล่องไหนตอบ รถรุ่นนี้อาจใช้ที่อยู่กล่องคนละแบบ');
    for (const m of answered) {
      const panel = h('div', 'panel'), title = h('div', 'block-title');
      panel.dataset.module = m.short;
      title.append(h('span', '', m.name + ' (' + m.short + ')'),
        h('span', 'badge ' + (!m.supported ? '' : m.dtcs.length ? 'bad' : 'ok'), !m.supported ? 'อ่านโค้ดไม่ได้' : m.dtcs.length ? m.dtcs.length + ' โค้ด' : 'ไม่มีโค้ด'));
      panel.append(title);
      for (const d of m.dtcs) {
        const kind = O.FTB[d.ftb] || (d.ftb === '00' ? '' : 'ชนิดอาการ ' + d.ftb);
        panel.append(codeCard(d.code, [[O.dtcStatusText(d.status), d.status & 1 ? 'bad' : 'warn']], db, kind));
      }
      box.append(panel);
    }
    const silent = results.filter(m => !m.answered).map(m => m.short);
    if (silent.length && answered.length) box.append(h('p', 'hint', 'ไม่ตอบ (อาจไม่มีในรถคันนี้): ' + silent.join(' ')));
  }

  async function scanModules() {
    const elm = state.elm, car = state.car;
    if (!elm || !car) return message('modMsg', 'ต่อกล่องและต่อรถก่อน');
    if (car.proto !== '6' && car.proto !== '8') return message('modMsg', 'รถคันนี้ไม่ใช่ CAN แบบที่รองรับ สแกนกล่องอื่นไม่ได้');
    $('btnModules').disabled = true;
    $('modules').textContent = '';
    message('modMsg', 'กำลังเตรียม…');
    try {
      const result = await elm.exclusive(async send => {
        if (!state.demo && O.decodePid(await send('010D').catch(() => ''), '0D') > 0) return null;
        return O.scanModules(send, car.proto, (i, n, name) => message('modMsg', 'กำลังถาม ' + name + ' (' + (i + 1) + '/' + n + ')'));
      });
      if (state.elm !== elm) return message('modMsg', '');
      if (!result) return message('modMsg', 'จอดรถก่อน แล้วค่อยสแกน');
      state.modules = result;
      renderModules(result, await loadDb());
    } catch (e) {
      log('สแกนกล่องไม่สำเร็จ: ' + e.message);
      message('modMsg', 'สแกนไม่สำเร็จ ลองอีกครั้ง');
    } finally {
      $('btnModules').disabled = false;
    }
  }

  /* ---------- Nissan CVT ---------- */
  // While this runs the adapter talks to the transmission only, so the normal polling stops until it ends.
  let cvtRun = null;

  function cvtButton(running) {
    $('btnCvt').textContent = running ? 'หยุดอ่าน' : 'เช็คเกียร์ CVT';
    $('btnCvt').disabled = false;
  }
  function cvtStamp(live) {
    const r = state.cvt;
    $('cvtWhen').textContent = !r ? '' : live ? 'กำลังอ่านสด' : 'ค่าล่าสุดเมื่อ ' + new Date(r.seen).toLocaleTimeString('th-TH');
  }
  function stopCvt() {
    if (!cvtRun || cvtRun.stop) return;
    cvtRun.stop = true;
    $('btnCvt').textContent = 'กำลังหยุด…';
    $('btnCvt').disabled = true;
    state.cvtTemp = null;
    checkAlerts();
  }

  async function runCvt() {
    if (cvtRun) return stopCvt();
    const elm = state.elm, car = state.car;
    if (!elm || !car) return message('cvtMsg', elm ? 'ยังคุยกับรถไม่ได้ ไปที่หน้าปัดแล้วกด “ลองใหม่”' : 'ต่อกล่องก่อน (แท็บหน้าปัด) แล้วค่อยเช็คเกียร์');
    if (car.proto !== '6' && car.proto !== '8') return message('cvtMsg', 'รถคันนี้ไม่ใช่ CAN แบบที่รองรับ อ่านกล่องเกียร์ไม่ได้');
    const run = cvtRun = { stop: false };
    const alive = () => cvtRun === run && !run.stop && state.elm === elm;
    state.run++;
    cvtButton(true);
    message('cvtMsg', 'กำลังอ่านกล่องเกียร์…');
    keepAwake();
    let failed = false;
    try {
      const db = await loadDb();
      await elm.exclusive(async send => {
        if (!alive()) return;
        const engine = await O.readEngineSide(send);
        try {
          await O.openCvt(send, car.proto);
          const report = await O.readCvt(send, engine);
          if (state.elm !== elm) return;
          renderCvt(report, db);
          const d = report.data;
          if (!((d && d.known) || report.temp3048 != null || report.temp110C != null)) return;
          let misses = 0;
          while (alive() && misses < 3) {
            cvtStamp(true);
            const next = await O.pollCvt(send, report);
            if (!alive()) break;
            if (next) { misses = 0; renderCvtLive(report, next); } else misses++;
            await O.sleep(state.demo ? 250 : 200);
          }
          if (misses >= 3) { message('cvtMsg', 'กล่องเกียร์หยุดตอบ กุญแจดับอยู่หรือเปล่า กดเช็คอีกครั้งได้'); state.cvtTemp = null; checkAlerts(); }
        } finally {
          await O.closeCvt(send, car.proto);
        }
      });
    } catch (e) {
      log('อ่านกล่องเกียร์ไม่สำเร็จ: ' + e.message);
      failed = true;
    }
    if (cvtRun !== run) return;
    cvtRun = null;
    cvtButton(false);
    cvtStamp(false);
    state.cvtTemp = null;
    checkAlerts();
    if (state.elm !== elm) return;
    if (failed) {
      const answering = await elm.cmd('ATRV', 4000).then(() => true, () => false);
      if (state.elm !== elm) return;
      if (!answering) return lost();
      message('cvtMsg', 'อ่านกล่องเกียร์ไม่สำเร็จ ลองอีกครั้ง');
    }
    if (state.car === car && !cvtRun) poll(++state.run);
  }

  const cvtCodeList = report => [...new Set([...report.codes.stored, ...report.codes.pending, ...report.codes.permanent])];

  // Clears the gearbox module's fault codes, after a yes, with the car standing still; then reads it again.
  async function clearCvtCodes() {
    const elm = state.elm, car = state.car;
    if (!elm || !car || !state.cvt) return message('cvtClearMsg', 'ต่อกล่องและเช็คเกียร์ก่อน');
    const codes = cvtCodeList(state.cvt);
    const yes = await ask('ล้างโค้ดกล่องเกียร์?',
      (codes.length ? 'โค้ดที่จะลบ: ' + codes.join(' ') + ' (จดไว้ก่อน)' : 'ตอนนี้ไม่พบโค้ดในกล่องเกียร์')
      + '\nจอดรถ แล้วบิดกุญแจ ON โดยไม่สตาร์ท\nลบเฉพาะโค้ด ถ้ายังไม่ได้ซ่อม โค้ดจะกลับมาอีก', 'ล้างเลย', true);
    if (!yes || state.elm !== elm || state.car !== car) return;
    stopCvt();
    state.run++;
    $('btnCvtClear').disabled = true;
    message('cvtClearMsg', 'กำลังล้าง…');
    let result = 'unknown';
    try {
      result = await elm.exclusive(async send => {
        if (!state.demo && (await O.readEngineSide(send)).speed > 0) return 'moving';
        return O.clearTcm(send, car.proto);
      });
    } catch (e) {
      log('ล้างโค้ดกล่องเกียร์ไม่สำเร็จ: ' + e.message);
    }
    while (cvtRun) await O.sleep(50);
    $('btnCvtClear').disabled = false;
    if (state.elm !== elm || state.car !== car) return;
    if (result === 'done') {
      message('cvtClearMsg', 'ล้างแล้ว กำลังอ่านใหม่…');
      await O.sleep(state.demo ? 100 : 1500);
      if (state.elm !== elm || cvtRun) return;
      if (state.tab !== 'cvt') return void poll(++state.run);
      state.cleared = codes;
      return runCvt();
    }
    message('cvtClearMsg', result === 'moving' ? 'จอดรถก่อน แล้วค่อยล้างโค้ด'
      : result === 'refused' ? 'กล่องเกียร์ไม่ยอมให้ล้าง ลองดับเครื่องแล้วบิดกุญแจ ON อย่างเดียว'
      : 'ยังไม่ยืนยันว่าล้างสำเร็จ กด “เช็คเกียร์ CVT” ดูอีกครั้ง');
    if (!cvtRun) poll(++state.run);
  }

  function renderCvt(report, db) {
    state.cvt = report;
    if (state.cleared) {
      const left = cvtCodeList(report);
      message('cvtClearMsg', !report.codes.read && !left.length ? 'ส่งคำสั่งล้างแล้ว แต่อ่านโค้ดกลับมาเช็คไม่ได้'
        : left.length ? 'ล้างแล้ว แต่ยังมีโค้ดค้าง: ' + left.join(' ') + ' (ปัญหาอาจยังอยู่)' : 'ล้างแล้ว ไม่มีโค้ดค้างในกล่องเกียร์');
      state.cleared = null;
    } else message('cvtClearMsg', '');
    report.seen = report.time;
    $('cvtRawBox').hidden = true;
    $('cvtResult').hidden = false; $('cvtTip').hidden = true;
    const d = report.data, known = !!(d && d.known);
    message('cvtMsg', !report.answered ? 'กล่องเกียร์ไม่ตอบ รถคันนี้อาจไม่ใช่ Nissan เกียร์ CVT หรือใช้ที่อยู่กล่องคนละแบบ กดคัดลอกข้อมูลดิบส่งให้คนแก้แอพได้'
      : known ? ''
      : d ? 'รถคันนี้เรียงข้อมูลเกียร์คนละแบบ (' + d.length + ' ไบต์) แอพจึงไม่แสดงค่าที่อาจผิด กดคัดลอกข้อมูลดิบส่งให้คนแก้แอพได้'
      : 'กล่องเกียร์ตอบ แต่ไม่ส่งข้อมูลแบบ Nissan กดคัดลอกข้อมูลดิบส่งให้คนแก้แอพได้');
    $('cvtDoubt').hidden = !report.doubts.length;
    $('cvtDoubt').textContent = 'ค่าจากกล่องเกียร์ไม่ตรงกับกล่องเครื่อง (' + report.doubts.join(', ') + ') ตัวเลขในหน้านี้อาจผิด อย่าเพิ่งใช้ตัดสินใจ กดคัดลอกข้อมูลดิบส่งให้คนแก้แอพ';

    const wear = O.cvtWear(report.wear), limit = O.CVT_WEAR_LIMIT;
    $('cvtWear').textContent = report.wear == null ? '--' : report.wear.toLocaleString('en-US');
    $('cvtWearOf').textContent = ' / ' + limit.toLocaleString('en-US');
    $('cvtWearTag').textContent = wear ? wear.text : 'อ่านไม่ได้';
    $('cvtWearTag').className = 'badge ' + (wear ? wear.level : '');
    $('cvtWearFill').style.width = Math.min(100, (report.wear || 0) / limit * 100) + '%';
    $('cvtWearFill').className = wear ? (wear.level === 'bad' ? 'hot' : wear.level === 'warn' ? 'warn' : '') : '';

    const codes = report.codes, all = [...new Set([...codes.stored, ...codes.pending, ...codes.permanent])];
    const tag = $('cvtCodesTag');
    tag.textContent = all.length ? all.length + ' โค้ด' : codes.read ? 'ไม่มีโค้ด' : 'อ่านไม่ได้';
    tag.className = 'badge ' + (all.length ? 'bad' : codes.read ? 'ok' : '');
    message('cvtCodesHint', codes.read || all.length ? '' : 'กล่องเกียร์ไม่ตอบคำสั่งอ่านโค้ด ไม่ได้แปลว่าไม่มีโค้ด');
    renderCodeGroups($('cvtCodes'), codes.stored, codes.pending, codes.permanent, db, c => O.tcmInfo(c, db));
    renderCvtLive(report, report);
  }

  // `x` is the first report or a later refresh of it.
  function renderCvtLive(report, x) {
    const now = O.cvtTempNow(x), zone = now && O.cvtZone(now.value), d = x.data && x.data.known ? x.data : null;
    report.seen = Date.now();
    $('cvtTemp').textContent = now ? Math.round(now.value) : '--';
    $('cvtTemp').parentNode.className = 'num cvt-temp ' + (zone ? zone.level : '');
    $('cvtZone').hidden = !zone;
    $('cvtZone').textContent = zone ? zone.text : '';
    $('cvtZone').className = 'badge ' + (zone ? (zone.level === 'cold' ? '' : zone.level) : '');
    $('cvtMark').hidden = !now;
    if (now) $('cvtMark').style.left = Math.max(0, Math.min(100, now.value / 1.3)) + '%';
    $('cvtAdvice').textContent = zone ? zone.advice : 'อ่านอุณหภูมิไม่ได้ในรถคันนี้';
    $('cvtAdvice').className = 'verdict ' + (zone ? zone.level : '');
    state.cvtTemp = cvtRun && !report.doubts.length && now ? now.value : null;

    $('cvtStats').hidden = $('cvtMore').hidden = !d;
    if (d) {
      if (!report.doubts.length) { state.trip.speed(Date.now(), d.speed); state.trip.rpm(d.rpm); }
      const mpa = kpa => (kpa / 1000).toFixed(2);
      $('cvtStats').replaceChildren(
        stat('ตำแหน่งเกียร์', (d.range || '--') + (d.sport ? ' สปอร์ต' : '')), stat('อัตราทด', d.ratio.toFixed(2)),
        stat('รอบเครื่อง', String(d.rpm), 'rpm'), stat('ความเร็ว', String(d.speed), 'km/h'),
        stat('พูลเลย์ขับ', String(d.priRpm), 'rpm'), stat('พูลเลย์ตาม', String(d.secRpm), 'rpm'),
        stat('แรงดันพูลเลย์ตาม', mpa(d.secP), 'MPa'), stat('แรงดันหลัก', mpa(d.lineP), 'MPa'),
        stat('สเต็ปมอเตอร์', String(d.step)), stat('คันเร่ง', d.pedal.toFixed(0), '%'));
      const rows = [['อัตราทดเป้าหมาย', d.targetRatio.toFixed(2)], ['สเต็ปมอเตอร์เป้าหมาย', d.targetStep],
        ['แรงดันพูลเลย์ขับ', mpa(d.priP) + ' MPa'], ['แรงดันพูลเลย์ตามเป้าหมาย', mpa(d.targetSecP) + ' MPa'],
        ['แรงดันล็อกอัพ', mpa(d.lockupP) + ' MPa'], ['สลิปทอร์คคอนเวอร์เตอร์', d.slip + ' rpm'],
        ['ค่าอุณหภูมิในกล่อง', d.tempCount], ['ไฟเซนเซอร์อุณหภูมิ', d.tempV.toFixed(2) + ' V'], ['ไฟเลี้ยงกล่องเกียร์', d.ignV.toFixed(1) + ' V'],
        ...d.solenoids.map((s, i) => ['โซลินอยด์ ' + (i + 1) + ' สั่ง / จริง', s.command.toFixed(2) + ' / ' + s.actual.toFixed(2) + ' A']),
        ['เบรก', d.brake ? 'เหยียบ' : 'ปล่อย'], ['โหมดแมนนวล', d.manual ? 'ใช่' : 'ไม่']];
      if (report.temp3048 != null) rows.push(['อุณหภูมิจากคำสั่ง 223048', report.temp3048 + ' °C']);
      if (report.temp110C != null) rows.push(['อุณหภูมิจากคำสั่ง 22110C', report.temp110C + ' °C']);
      $('cvtDetail').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', '', k), h('dd', '', String(v))]));
    }
    checkAlerts();
  }

  async function copyCvt(button) {
    const r = state.cvt;
    if (!r) return;
    const text = [APP_NAME + ' ' + APP_VERSION + ' · ข้อมูลดิบกล่องเกียร์', new Date(r.time).toLocaleString('th-TH'),
      'protocol ' + (state.car ? state.car.proto : '-'), ...r.raw].join('\n');
    try { await copyText(text); flash(button, 'คัดลอกแล้ว'); }
    catch (e) { $('cvtRawBox').value = text; $('cvtRawBox').hidden = false; $('cvtRawBox').select(); }
  }

  /* ---------- report, search, history ---------- */
  function buildReport(db) {
    const s = state.scan, lines = ['รายงานเช็ครถ — ' + APP_NAME, new Date(s.time).toLocaleString('th-TH')];
    if (s.vin) lines.push('เลขตัวถัง (VIN): ' + s.vin);
    if (s.status) lines.push('ไฟเครื่องยนต์: ' + (s.status.mil ? 'ติด' : 'ดับ'));
    const group = (title, codes) => {
      if (!codes || !codes.length) return;
      lines.push('', title);
      codes.forEach(c => lines.push('• ' + c + ' ' + O.dtcInfo(c, db).title));
    };
    group('โค้ดยืนยันแล้ว', s.stored);
    group('โค้ดรอยืนยัน', s.pending);
    group('โค้ดถาวร', s.permanent);
    if (!allCodes(s).length) lines.push('', 'ไม่พบโค้ดเสียของเครื่องยนต์');
    if (s.freeze) {
      lines.push('', 'ข้อมูลตอนเกิดปัญหา (' + s.freeze.code + ')');
      s.freeze.values.forEach(x => lines.push('• ' + O.PIDS[x.pid].name + ': ' + pidText(x.pid, x.v)));
    }
    if (s.readiness) {
      const waiting = s.readiness.monitors.filter(m => !m.ready).map(m => m.name);
      lines.push('', 'ความพร้อมระบบ: ' + (waiting.length ? 'ยังไม่พร้อม ' + waiting.join(', ') : 'พร้อมครบ'));
    }
    if (state.scanLive && state.modules) {
      lines.push('', 'กล่องอื่น: ตอบ ' + state.modules.filter(m => m.answered).length + ' กล่อง');
      state.modules.forEach(m => m.dtcs.forEach(d => lines.push('• ' + m.short + ' ' + d.code + ':' + d.ftb + ' ' + O.dtcInfo(d.code, db).title)));
    }
    return lines.join('\n');
  }

  async function shareReport(button) {
    if (!state.scan) return;
    const text = buildReport(await loadDb());
    if (native) return native.share('รายงานเช็ครถ', text);
    if (navigator.share) {
      try { await navigator.share({ title: 'รายงานเช็ครถ', text }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(text); flash(button, 'คัดลอกรายงานแล้ว'); }
    catch (e) { $('reportBox').value = text; $('reportBox').hidden = false; $('reportBox').select(); }
  }

  let searchTimer = 0;
  async function runSearch() {
    const q = $('q').value.trim(), db = await loadDb(), box = $('found');
    const hits = O.searchDtc(q, db);
    box.textContent = '';
    if (!hits.length && /^[pcbu][0-3][0-9a-f]{3}$/i.test(q)) hits.push(q.toUpperCase());
    else if (!hits.length && q.length >= 2) box.append(h('div', 'msg', 'ไม่พบ ลองพิมพ์โค้ด เช่น P0420'));
    hits.slice(0, 30).forEach(code => box.append(codeCard(code, [], db)));
    if (hits.length > 30) box.append(h('p', 'hint', 'แสดง 30 รายการแรก พิมพ์ให้ละเอียดขึ้นเพื่อกรอง'));
  }

  function saveHistory(scan) {
    const list = store.get(vkey('history'), []);
    list.unshift(scan);
    store.set(vkey('history'), list.slice(0, 30));
    renderHistory();
  }

  function renderHistory() {
    const box = $('history'), list = store.get(vkey('history'), []);
    box.textContent = '';
    if (!list.length) { box.append(h('div', 'msg', 'ยังไม่มีประวัติ (โหมดจำลองไม่บันทึก)')); return; }
    for (const scan of list) {
      const codes = allCodes(scan), item = h('button', 'btn item');
      item.append(h('b', '', new Date(scan.time).toLocaleString('th-TH')), h('span', '', codes.length ? codes.join(' ') : 'ไม่พบโค้ด'));
      item.onclick = async () => { renderScan(scan, await loadDb(), true); message('codeMsg', ''); window.scrollTo(0, 0); };
      box.append(item);
    }
    const wipe = h('button', 'link', 'ลบประวัติทั้งหมด');
    wipe.id = 'btnWipe';
    wipe.onclick = async () => {
      if (!(await ask('ลบประวัติทั้งหมด?', 'ลบเฉพาะประวัติของคันที่ใช้อยู่ ในเครื่องนี้ ไม่เกี่ยวกับโค้ดในรถ', 'ลบ', true))) return;
      store.set(vkey('history'), []);
      renderHistory();
    };
    box.append(wipe);
  }

  /* ---------- vehicles (garage) UI ---------- */
  function activeVehicle() { return vehiclesList().find(v => v.id === state.vehicleId) || null; }

  function renderHeaderVehicle() {
    const list = vehiclesList(), mine = activeVehicle();
    $('hdrVehicle').hidden = list.length <= 1;
    $('hdrVehicle').textContent = mine ? mine.name : '';
  }

  function switchVehicle(id) {
    const list = vehiclesList();
    if (id === state.vehicleId || !list.some(v => v.id === id)) return;
    state.vehicleId = id;
    store.set('activeVehicle', id);
    state.realTrip = new O.Trip(store.get(vkey('trip'), null));
    if (!state.demo) state.trip = state.realTrip;
    log('สลับไปใช้รถ "' + list.find(v => v.id === id).name + '"');
    renderGarage();
    renderHeaderVehicle();
    renderHistory();
    if (state.tool === 'trip') renderTrip();
  }

  // Match an auto-read VIN to a saved vehicle: switch to it if it's a different one
  // we already know, or save the VIN against the active vehicle if it has none yet.
  function bindVin(vin) {
    if (!vin) return;
    const list = vehiclesList(), match = list.find(v => v.vin === vin);
    if (match) {
      if (match.id !== state.vehicleId) switchVehicle(match.id);
      return;
    }
    const mine = list.find(v => v.id === state.vehicleId);
    if (mine && !mine.vin) {
      mine.vin = vin;
      saveVehicles(list);
      log('บันทึก VIN ' + vin + ' ให้รถ "' + mine.name + '"');
      renderGarage();
    }
  }

  function addVehicle(name) {
    const list = vehiclesList();
    const id = 'v' + (Date.now().toString(36)) + Math.floor(Math.random() * 1000);
    list.push({ id, name, vin: null });
    saveVehicles(list);
    switchVehicle(id);
  }

  function renameVehicle(id, name) {
    const list = vehiclesList(), v = list.find(x => x.id === id);
    if (!v || !name || name === v.name) return;
    v.name = name;
    saveVehicles(list);
    renderHeaderVehicle();
  }

  async function removeVehicle(id) {
    const list = vehiclesList();
    if (list.length <= 1) return;
    const left = list.filter(v => v.id !== id);
    saveVehicles(left);
    store.remove(vkey('history', id));
    store.remove(vkey('trip', id));
    if (state.vehicleId === id) switchVehicle(left[0].id);
    else renderGarage();
  }

  function renderGarage() {
    const list = vehiclesList(), box = $('garage');
    box.textContent = '';
    list.forEach(v => {
      const nameField = h('label', 'field stack');
      const nameInput = h('input');
      nameInput.type = 'text'; nameInput.value = v.name; nameInput.autocomplete = 'off'; nameInput.setAttribute('aria-label', 'ชื่อรถ');
      nameInput.onchange = () => { renameVehicle(v.id, nameInput.value.trim()); renderGarage(); };
      nameField.append(h('span', '', 'ชื่อรถ'), nameInput);

      const infoField = h('div', 'field');
      infoField.append(h('span', 'lab', v.vin ? 'VIN ' + v.vin : 'ยังไม่ทราบ VIN (ต่อรถคันนี้ครั้งแรก แอพจะจำให้เอง)'));
      const row = h('div', 'btnrow');
      const sel = h('button', 'btn small', v.id === state.vehicleId ? 'ใช้อยู่' : 'ใช้คันนี้');
      sel.disabled = v.id === state.vehicleId;
      sel.onclick = () => switchVehicle(v.id);
      row.append(sel);
      if (list.length > 1) {
        const del = h('button', 'btn small', 'ลบ');
        del.onclick = async () => {
          if (await ask('ลบ "' + v.name + '"?', 'ประวัติโค้ดและทริปของคันนี้ในเครื่องนี้จะหายไปด้วย (ไม่เกี่ยวกับโค้ดในรถ)', 'ลบ', true)) removeVehicle(v.id);
        };
        row.append(del);
      }
      infoField.append(row);
      box.append(nameField, infoField);
    });
  }

  /* ---------- live list, graph, recording ---------- */
  function buildLiveList() {
    const list = $('liveList');
    list.textContent = '';
    state.liveKeys = ['volt', ...Object.keys(O.PIDS).filter(p => state.car.supported.has(p)).sort()];
    if (!state.liveKeys.includes(state.graph)) state.graph = state.liveKeys.includes('0C') ? '0C' : null;
    for (const key of state.liveKeys) {
      const meta = metaFor(key), li = h('li'), value = h('span', 'v');
      li.id = 'l-' + key;
      li.tabIndex = 0;
      li.setAttribute('aria-selected', key === state.graph);
      value.append(h('b', '', fmt(key, state.v[key])), h('small', '', meta.unit));
      li.append(h('span', '', meta.name), value);
      li.onclick = () => pickGraph(key);
      li.onkeydown = e => { if (e.key === 'Enter') pickGraph(key); };
      list.append(li);
    }
    pickGraph(state.graph);
  }

  function pickGraph(key) {
    if (key !== state.graph) state.points = [];
    state.graph = key;
    document.querySelectorAll('#liveList li').forEach(li => li.setAttribute('aria-selected', li.id === 'l-' + key));
    $('gName').textContent = key ? metaFor(key).name : 'แตะค่าด้านล่างเพื่อดูกราฟ';
    drawGraph();
  }

  function drawLine(canvas, points, digits, minSpan) {
    const w = canvas.clientWidth, height = canvas.clientHeight;
    if (!w || !height) return;
    const ratio = window.devicePixelRatio || 1, g = canvas.getContext('2d'), css = getComputedStyle(document.documentElement);
    canvas.width = w * ratio; canvas.height = height * ratio;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.strokeStyle = css.getPropertyValue('--line').trim();
    g.lineWidth = 1;
    for (const y of [1, height / 2, height - 1]) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    if (points.length < 2) return null;
    const min = Math.min(...points), max = Math.max(...points), span = Math.max(max - min, minSpan || Math.pow(10, -digits) * 4);
    const low = (min + max) / 2 - span / 2;
    g.strokeStyle = css.getPropertyValue('--accent').trim();
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.beginPath();
    points.forEach((p, i) => {
      const x = (i / (points.length - 1)) * w, y = height - 6 - ((p - low) / span) * (height - 12);
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    });
    g.stroke();
    return { min, max };
  }

  function drawGraph() {
    const key = state.graph, digits = key ? metaFor(key).d : 0;
    const range = drawLine($('gCanvas'), key ? state.points : [], digits);
    $('gNow').textContent = key && state.v[key] != null ? fmt(key, state.v[key]) + ' ' + metaFor(key).unit : '';
    $('gRange').textContent = range ? 'ต่ำสุด ' + range.min.toFixed(digits) + ' · สูงสุด ' + range.max.toFixed(digits) : '';
  }

  function stopRecording() {
    const rec = state.rec;
    if (!rec) return;
    clearInterval(rec.timer);
    state.rec = null;
    if (rec.rows.length) state.lastRec = rec;
    $('btnRec').textContent = '● บันทึกข้อมูล';
    $('recInfo').textContent = rec.rows.length ? 'บันทึกไว้ ' + rec.rows.length + ' แถว' : '';
  }

  function toggleRecording() {
    if (state.rec) { stopRecording(); return; }
    if (!state.car) return;
    const rec = { keys: state.liveKeys.slice(), rows: [], start: Date.now() };
    rec.timer = setInterval(() => {
      rec.rows.push([((Date.now() - rec.start) / 1000).toFixed(1), ...rec.keys.map(k => (state.v[k] == null ? '' : +state.v[k].toFixed(3)))]);
      $('recInfo').textContent = 'กำลังบันทึก ' + rec.rows.length + ' แถว (แถวละ 1 วินาที)';
      $('btnCsv').disabled = false;
      if (rec.rows.length >= 20000) stopRecording();
    }, 1000);
    state.rec = rec;
    $('btnCsv').disabled = true;
    $('btnRec').textContent = '■ หยุดบันทึก';
    $('recInfo').textContent = 'กำลังบันทึก…';
  }

  async function saveCsv() {
    const rec = state.rec || state.lastRec;
    if (!rec || !rec.rows.length) return;
    const header = ['เวลา (วินาที)', ...rec.keys.map(k => metaFor(k).name + ' (' + metaFor(k).unit + ')')];
    const name = 'obd-' + new Date(rec.start).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.csv';
    const csv = O.toCsv(header, rec.rows), blob = new Blob([csv], { type: 'text/csv' });
    if (native) {
      const where = native.save(name, 'text/csv', csv);
      flash($('btnCsv'), where ? 'บันทึกแล้ว' : 'บันทึกไม่สำเร็จ');
      if (where) $('recInfo').textContent = 'บันทึกไฟล์ไว้ที่ ' + where;
      return;
    }
    if (framed) {
      try { await navigator.clipboard.writeText(csv); flash($('btnCsv'), 'คัดลอก CSV แล้ว'); }
      catch (e) { flash($('btnCsv'), 'ตัวอย่างนี้บันทึกไฟล์ไม่ได้'); }
      return;
    }
    if (isIOS) {
      const files = [new File([blob], name, { type: 'text/csv' })];
      if (navigator.canShare && navigator.canShare({ files })) {
        try { await navigator.share({ files }); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      try { await navigator.clipboard.writeText(csv); flash($('btnCsv'), 'คัดลอก CSV แล้ว'); return; } catch (e) { /* try a download */ }
    }
    const a = h('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /* ---------- tools ---------- */
  function stat(label, value, unit) {
    const card = h('div', 'card'), num = h('div', 'num');
    num.append(h('span', '', value), h('small', '', unit || ''));
    card.append(h('div', 'lab', label), num);
    return card;
  }
  const clock = secs => {
    const s = Math.floor(secs), m = Math.floor(s / 60) % 60;
    return Math.floor(s / 3600) + ':' + String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };
  const saveTrip = () => { if (!state.demo) store.set(vkey('trip'), state.trip); };

  function renderTrip() {
    const t = state.trip, fuel = t.hasFuel;
    const cost = fuel && cfg.price > 0 ? (t.liters * cfg.price).toFixed(0) : '--';
    $('tripStats').replaceChildren(
      stat('ระยะทาง', t.km.toFixed(2), 'km'), stat('เวลา', clock(t.secs)),
      stat('ความเร็วเฉลี่ย', t.avg.toFixed(0), 'km/h'), stat('ความเร็วสูงสุด', t.max.toFixed(0), 'km/h'),
      stat('รอบสูงสุด', t.maxRpm.toFixed(0), 'rpm'), stat('น้ำมันที่ใช้', fuel ? t.liters.toFixed(2) : '--', 'ลิตร'),
      stat('อัตราสิ้นเปลือง', t.kmPerL ? t.kmPerL.toFixed(1) : '--', 'กม./ล.'), stat('ค่าน้ำมัน', cost, 'บาท'));
    $('tripHint').textContent = !state.car ? 'ต่อรถก่อน ตัวเลขจะเริ่มนับเอง'
      : !fuelSource() ? 'คิดน้ำมันไม่ได้: รถไม่ส่งค่าอัตราใช้น้ำมัน (ถ้าเป็นเบนซิน ตั้งค่าเชื้อเพลิง = เบนซิน)'
      : 'น้ำมันและค่าน้ำมันเป็นค่าประมาณ' + (cfg.price > 0 ? '' : ' · ใส่ราคาน้ำมันในตั้งค่าเพื่อคิดเป็นบาท');
  }

  function renderAccel() {
    const a = state.accel;
    $('acTime').textContent = a.now.toFixed(1);
    $('acState').textContent = !state.car ? 'ต่อรถก่อน'
      : { stop: 'จอดรถให้นิ่งก่อน', ready: 'พร้อมแล้ว ออกตัวได้เลย', run: 'กำลังจับเวลา…', done: 'ถึง 100 km/h แล้ว' }[a.state];
    $('acSplits').replaceChildren(...[30, 60, 80, 100].map(k => stat('0–' + k, a.splits[k] != null ? a.splits[k].toFixed(1) : '--')));
  }

  function renderBattery() {
    const v = state.v.volt, running = state.v['0C'] > 400;
    $('batV').textContent = v == null ? '--' : v.toFixed(1);
    const verdict = state.elm ? O.assessBattery(v, running) : null;
    $('batText').textContent = !state.elm ? 'ต่อกล่องก่อน' : verdict ? (running ? 'เครื่องติด · ' : 'ดับเครื่อง · ') + verdict.text : '';
    $('batText').className = 'verdict ' + (verdict ? verdict.level : '');
    drawVolts();
  }
  function drawVolts() {
    const range = drawLine($('batCanvas'), state.volts, 1, 2);
    $('batRange').textContent = range ? 'ต่ำสุด ' + range.min.toFixed(1) + 'V · สูงสุด ' + range.max.toFixed(1) + 'V' : '';
  }

  const INFO = [['vin', 'เลขตัวถัง (VIN)'], ['ecu', 'ชื่อกล่อง ECU'], ['calid', 'Calibration ID'], ['cvn', 'CVN'], ['odo', 'เลขไมล์', 'km'],
    ['milKm', 'ระยะทางตั้งแต่ไฟเครื่องติด', 'km'], ['milMin', 'เวลาตั้งแต่ไฟเครื่องติด', 'นาที'], ['clearKm', 'ระยะทางหลังลบโค้ด', 'km'],
    ['clearMin', 'เวลาหลังลบโค้ด', 'นาที'], ['warmups', 'รอบอุ่นเครื่องหลังลบโค้ด', 'ครั้ง'], ['runSec', 'เครื่องติดมาแล้ว', 'วินาที'],
    ['protocol', 'โปรโตคอล'], ['adapter', 'รุ่นกล่อง']];
  const FUEL_TYPES = { 1: 'เบนซิน', 3: 'เอทานอล', 4: 'ดีเซล', 5: 'LPG', 6: 'CNG', 8: 'ไฟฟ้า' };

  // Diesel engines don't hold a fixed air:fuel ratio the way petrol engines do, so the
  // airflow-based estimate below isn't meaningful for them - show raw readings instead.
  function dieselLikely() {
    if (cfg.fuel === 'diesel') return true;
    if (cfg.fuel === 'petrol') return false;
    return !!(state.car && state.car.fuelType === 4);
  }
  function renderPower() {
    const rpm = state.v['0C'], maf = state.v['10'];
    if (!state.elm || !state.car) {
      $('pwStats').replaceChildren(stat('แรงม้าประมาณ', '--', 'HP'), stat('แรงบิดประมาณ', '--', 'Nm'));
      $('pwMsg').textContent = 'ต่อกล่องและต่อรถก่อน';
      $('pwMsg').className = 'verdict';
      return;
    }
    if (!state.car.supported.has('10')) {
      $('pwStats').replaceChildren(stat('แรงม้าประมาณ', '--', 'HP'), stat('แรงบิดประมาณ', '--', 'Nm'));
      $('pwMsg').textContent = 'รถคันนี้ไม่ส่งค่าอากาศเข้า (MAF) ประมาณแรงม้า/แรงบิดไม่ได้';
      $('pwMsg').className = 'verdict warn';
      return;
    }
    if (dieselLikely()) {
      $('pwStats').replaceChildren(stat('รอบเครื่อง', rpm == null ? '--' : rpm.toFixed(0), 'rpm'), stat('อากาศเข้า (MAF)', maf == null ? '--' : maf.toFixed(1), 'g/s'));
      $('pwMsg').textContent = 'เครื่องยนต์ดีเซล (' + (FUEL_TYPES[4] || 'ดีเซล') + ') ไม่คำนวณแรงม้า/แรงบิดให้ เพราะดีเซลไม่ใช้สัดส่วนอากาศ:น้ำมันคงที่แบบเบนซิน ตัวเลขจะคลาดเคลื่อนเกินจะเชื่อถือได้ · แสดงค่าดิบไว้แทน';
      $('pwMsg').className = 'verdict warn';
      return;
    }
    const est = O.estimatePower(maf, rpm);
    $('pwStats').replaceChildren(stat('แรงม้าประมาณ', est ? est.hp.toFixed(0) : '--', 'HP'), stat('แรงบิดประมาณ', est ? est.torque.toFixed(0) : '--', 'Nm'));
    $('pwMsg').textContent = !est ? 'ติดเครื่องแล้วกดคันเร่งลองดู' : 'ค่าประมาณขณะนี้ · เทียบแนวโน้มกับตัวเองเท่านั้น';
    $('pwMsg').className = 'verdict';
  }

  async function readInfo() {
    const elm = state.elm, car = state.car;
    if (!elm || !car) return message('infoMsg', 'ต่อกล่องและต่อรถก่อน');
    $('btnInfo').disabled = true;
    message('infoMsg', 'กำลังอ่าน…');
    try {
      const info = await elm.exclusive(send => O.readInfo(send, car));
      if (state.elm !== elm) return message('infoMsg', '');
      const list = $('infoList');
      list.textContent = '';
      const row = (label, value) => list.append(h('dt', '', label), h('dd', '', value));
      for (const [key, label, unit] of INFO) {
        let value = info[key];
        if (Array.isArray(value)) value = value.join(', ');
        if (value == null || value === '' || value === '?') continue;
        row(label, (typeof value === 'number' ? value.toFixed(0) : value) + (unit ? ' ' + unit : ''));
      }
      if (FUEL_TYPES[car.fuelType]) row('เชื้อเพลิง', FUEL_TYPES[car.fuelType]);
      row('ค่าที่รถส่งได้', (state.liveKeys.length - 1) + ' รายการ');
      list.hidden = false;
      message('infoMsg', '');
    } catch (e) {
      message('infoMsg', 'อ่านไม่สำเร็จ ลองอีกครั้ง');
    } finally {
      $('btnInfo').disabled = false;
    }
  }

  function openHud() {
    state.hud = true;
    $('hud').hidden = false;
    $('hud').classList.toggle('mirror', cfg.mirror);
    unlockAudio();
    keepAwake();
    if (native) native.immersive(true);
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }
  function closeHud() {
    if (!state.hud) return;
    state.hud = false;
    $('hud').hidden = true;
    if (native) native.immersive(document.body.classList.contains('focus'));
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  /* ---------- settings ---------- */
  // The same setting can have more than one switch on screen; keep them in step.
  function markSegs(key) {
    document.querySelectorAll('.seg[data-set="' + key + '"] button').forEach(b => b.setAttribute('aria-selected', b.dataset.v === cfg[key]));
  }
  function bindSettings() {
    document.querySelectorAll('[data-set]').forEach(el => {
      const key = el.dataset.set;
      if (el.classList.contains('seg')) {
        el.querySelectorAll('button').forEach(b => {
          b.onclick = () => {
            cfg[key] = b.dataset.v; saveCfg(); markSegs(key);
            if (key === 'dash') applyDash(); else applyTheme();
            buildCards();
          };
        });
        markSegs(key);
      } else if (el.type === 'url') {
        el.value = cfg[key] || '';
        el.onchange = () => {
          const v = el.value.trim();
          cfg[key] = v && !/^https?:\/\//i.test(v) ? 'https://' + v : v;
          el.value = cfg[key];
          saveCfg();
        };
      } else if (el.type === 'checkbox') {
        el.checked = !!cfg[key];
        el.onchange = () => { cfg[key] = el.checked; saveCfg(); checkAlerts(); };
      } else {
        const shown = () => (key === 'price' && !cfg[key] ? '' : cfg[key]);
        el.value = shown();
        el.onchange = () => {
          const n = parseFloat(el.value);
          cfg[key] = Number.isFinite(n) && n >= 0 ? n : DEFAULTS[key];
          el.value = shown();
          saveCfg();
          if (key === 'coolantMax') applyDash();
        };
      }
    });
  }

  /* ---------- new versions ---------- */
  // version.json sits beside the page on a web server; the Android app is told the address in Settings.
  function updateBase() {
    if (native) return /^https:\/\//i.test(cfg.updateUrl) ? cfg.updateUrl.replace(/\/+$/, '') + '/' : '';
    return !framed && /^https?:$/.test(location.protocol) ? new URL('.', location.href).href : '';
  }
  async function readRelease(base) {
    const url = base + 'version.json?t=' + Date.now();
    try {
      const text = native ? await native.fetchText(url) : await fetch(url, { cache: 'no-store' }).then(r => (r.ok ? r.text() : null));
      const release = JSON.parse(text);
      return release && typeof release.version === 'string' ? release : null;
    } catch (e) { return null; }
  }
  async function checkUpdate(asked) {
    const base = updateBase(), say = text => { if (asked) message('updateMsg', text); };
    if (!base) {
      return say(native ? 'ใส่ที่อยู่เว็บสำหรับอัปเดตก่อน (ขึ้นต้นด้วย https://)' : 'เปิดจากไฟล์ตรงๆ เช็คเองไม่ได้ ให้เอาไฟล์ใหม่มาแทนไฟล์เดิม');
    }
    say('กำลังตรวจ…');
    const release = await readRelease(base);
    if (!release) return say('เช็คไม่ได้ ดูว่ามีเน็ต และที่อยู่ถูกต้อง');
    const apk = typeof release.apk === 'string' && /^[\w.-]+\.apk$/.test(release.apk) ? base + release.apk : '';
    const newer = O.versionCode(release.version) > O.versionCode(APP_VERSION) && (!native || !!apk);
    state.apk = apk;
    $('update').hidden = !newer;
    $('updateText').textContent = newer ? 'มีเวอร์ชันใหม่ ' + release.version : '';
    say(newer ? 'มีเวอร์ชันใหม่ ' + release.version + ' กดปุ่ม “อัปเดต” ด้านบน' : 'ใช้เวอร์ชันล่าสุดแล้ว (' + APP_VERSION + ')');
    // An Android phone on the web page is offered the app.
    if (!native && isAndroid && apk) { $('btnApk').href = apk; $('btnApk').hidden = false; }
  }
  function installUpdate() {
    if (native) return native.openUrl(state.apk);
    const reload = () => location.reload();
    if (!navigator.serviceWorker) return reload();
    navigator.serviceWorker.getRegistration().then(r => r && r.update()).then(reload, reload);
  }

  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; $('btnInstall').hidden = false; });
  window.addEventListener('appinstalled', () => { $('btnInstall').hidden = true; });
  async function install() {
    const prompt = installPrompt;
    if (!prompt) return;
    installPrompt = null;
    $('btnInstall').hidden = true;
    prompt.prompt();
  }

  /* ---------- events ---------- */
  $('btnConnect').onclick = () => { unlockAudio(); connect(primaryMethod, false); };
  $('btnAlt').onclick = () => { unlockAudio(); if (native) connect('native', true); else connect('ble', !hasSerial); };
  $('btnBtSettings').onclick = () => native.bluetoothSettings();
  $('btnInstall').onclick = install;
  $('btnFocus').onclick = () => setFocus(true);
  $('btnFocusOff').onclick = () => setFocus(false);
  $('btnCvtClear').onclick = clearCvtCodes;
  $('btnUpdate').onclick = installUpdate;
  $('btnCheckUpdate').onclick = () => checkUpdate(true);
  $('btnDemo').onclick = () => { unlockAudio(); connect('demo'); };
  $('btnOff').onclick = () => { state.retry++; notice(''); disconnect().then(() => showTab('dash')); };
  $('btnRetry').onclick = () => talkToCar().catch(e => log(e.message));
  $('btnMilGo').onclick = () => { showTab('codes'); scanCodes(); };
  $('btnScan').onclick = scanCodes;
  $('btnClear').onclick = clearCodes;
  $('btnShare').onclick = e => shareReport(e.currentTarget);
  $('btnModules').onclick = scanModules;
  $('btnCvt').onclick = () => { unlockAudio(); runCvt(); };
  $('btnCvtRaw').onclick = e => copyCvt(e.currentTarget);
  $('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250); };
  $('btnRec').onclick = toggleRecording;
  $('btnCsv').onclick = saveCsv;
  document.querySelectorAll('.tile[data-tool]').forEach(b => {
    b.onclick = () => { if (b.dataset.tool === 'accel') state.accel.reset(); showTool(b.dataset.tool); };
  });
  document.querySelectorAll('.back').forEach(b => { b.onclick = () => showTool(null); });
  $('vAddGo').onclick = () => {
    const name = $('vAddName').value.trim();
    if (!name) return;
    $('vAddName').value = '';
    addVehicle(name);
  };
  $('btnTripReset').onclick = async () => {
    if (!(await ask('เริ่มนับทริปใหม่?', 'ระยะทาง เวลา และน้ำมันของทริปนี้จะกลับเป็นศูนย์', 'เริ่มใหม่', false))) return;
    state.trip = new O.Trip();
    if (!state.demo) { state.realTrip = state.trip; store.set(vkey('trip'), state.trip); }
    renderTrip();
  };
  $('btnAccelReset').onclick = () => { state.accel.reset(); renderAccel(); };
  $('btnInfo').onclick = readInfo;
  $('btnHud').onclick = openHud;
  $('hudClose').onclick = closeHud;
  $('hudMirror').onclick = () => { cfg.mirror = !cfg.mirror; saveCfg(); $('hud').classList.toggle('mirror', cfg.mirror); };
  $('btnFull').hidden = !!native || !document.documentElement.requestFullscreen || framed;
  $('btnFull').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
    keepAwake();
  };
  $('btnCopy').onclick = e => copyLog(e.currentTarget);
  $('btnCopyHome').onclick = e => copyLog(e.currentTarget);
  $('logBox').ontoggle = renderLog;
  document.querySelectorAll('#seg button').forEach(b => { b.onclick = () => selectOs(b.dataset.os); });
  document.querySelectorAll('#tabs button').forEach(b => {
    b.onclick = () => { if (b.dataset.tab === 'tools' && state.tab === 'tools') state.tool = null; showTab(b.dataset.tab); };
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.link) keepAwake();
    else saveTrip();
  });
  if (darkQuery.addEventListener) darkQuery.addEventListener('change', applyTheme);
  window.addEventListener('resize', () => { drawGraph(); drawVolts(); });

  // The Android app's back button: close whatever is on top before leaving.
  window.__appBack = () => {
    if (state.dialog) { state.dialog(false); return true; }
    if (state.hud) { closeHud(); return true; }
    if (document.body.classList.contains('focus')) { setFocus(false); return true; }
    if (state.tab === 'tools' && state.tool) { showTool(null); return true; }
    if (state.tab !== 'dash') { showTab('dash'); return true; }
    return false;
  };
  window.__appTheme = applyTheme;
  document.addEventListener('fullscreenchange', () => { if (!native && !document.fullscreenElement) setFocus(false); });

  $('appVersion').textContent = APP_VERSION;
  $('updateUrlField').hidden = !native || iosApp;
  if (iosApp) {
    $('btnCheckUpdate').hidden = true;
    message('updateMsg', 'อัปเดต: เอาไฟล์ .ipa ตัวใหม่มาลงทับด้วย Sideloadly ใช้ Apple ID เดิม ข้อมูลในแอพไม่หาย');
  }
  setupConnectScreen();
  if (framed) $('btnCsv').textContent = 'คัดลอก CSV';
  bindSettings();
  renderGarage();
  renderHeaderVehicle();
  applyDash();
  applyTheme();
  refreshPanels();
  if (updateBase()) setTimeout(() => checkUpdate(false), 1500);

  // When hosted on a web server, make it installable and usable offline.
  if (!framed && /^https?:$/.test(location.protocol)) {
    const link = h('link');
    link.rel = 'manifest';
    link.href = 'obd.webmanifest';
    document.head.append(link);
    if (navigator.serviceWorker) navigator.serviceWorker.register('obd-sw.js').catch(() => {});
  }
})();
