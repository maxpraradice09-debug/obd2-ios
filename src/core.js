/* OBD core: protocol parsing, ELM327 session, links and the maths behind the tools. No DOM here. */
(function (root) {
  'use strict';

  const ERR_RE = /UNABLE ?TO ?CONNECT|NO ?DATA|CAN ?ERROR|BUS ?INIT: ?\.*ERROR|BUS ?ERROR|BUS ?BUSY|FB ?ERROR|DATA ?ERROR|LV ?RESET|STOPPED|BUFFER ?FULL/i;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const bytes = hex => (hex.match(/../g) || []).map(h => parseInt(h, 16));
  const printable = list => list.filter(b => b >= 32 && b < 127).map(b => String.fromCharCode(b)).join('').trim();

  function toLines(raw) {
    return String(raw).toUpperCase().split(/[\r\n]+/)
      .map(s => s.replace(/[\s\u0000>]/g, ''))
      .filter(s => s && !s.startsWith('SEARCHING') && !s.startsWith('BUSINIT'));
  }

  // Joins CAN multi-frame replies ("014", "0:4902...", "1:...") into one hex string per message.
  function toMessages(raw) {
    const out = [];
    let multi = null;
    for (const line of toLines(raw)) {
      if (/^[0-9A-F]{3}$/.test(line)) { multi = { len: parseInt(line, 16), data: '' }; out.push(multi); continue; }
      const seg = line.match(/^[0-9A-F]:([0-9A-F]+)$/);
      if (seg) { if (multi) multi.data += seg[1]; continue; }
      if (/^[0-9A-F]+$/.test(line) && line.length % 2 === 0) out.push({ data: line });
    }
    return out.map(m => (m.len != null ? m.data.slice(0, m.len * 2) : m.data));
  }

  /* ---------- mode 01 / 02 parameters (SAE J1979) ---------- */
  const pct = a => a * 100 / 255, temp = a => a - 40, trim = a => a * 100 / 128 - 100, word = (a, b) => a * 256 + b;
  const PIDS = {};
  const def = (pid, n, name, unit, f, d) => { PIDS[pid] = { n, name, unit, f, d: d || 0 }; };
  def('04', 1, 'โหลดเครื่องยนต์', '%', pct);
  def('05', 1, 'อุณหภูมิน้ำหล่อเย็น', '°C', temp);
  def('06', 1, 'ชดเชยน้ำมันระยะสั้น แบงก์ 1', '%', trim, 1);
  def('07', 1, 'ชดเชยน้ำมันระยะยาว แบงก์ 1', '%', trim, 1);
  def('08', 1, 'ชดเชยน้ำมันระยะสั้น แบงก์ 2', '%', trim, 1);
  def('09', 1, 'ชดเชยน้ำมันระยะยาว แบงก์ 2', '%', trim, 1);
  def('0A', 1, 'แรงดันน้ำมันเชื้อเพลิง', 'kPa', a => a * 3);
  def('0B', 1, 'แรงดันท่อไอดี (MAP)', 'kPa', a => a);
  def('0C', 2, 'รอบเครื่องยนต์', 'rpm', (a, b) => word(a, b) / 4);
  def('0D', 1, 'ความเร็วรถ', 'km/h', a => a);
  def('0E', 1, 'องศาจุดระเบิดล่วงหน้า', '°', a => a / 2 - 64, 1);
  def('0F', 1, 'อุณหภูมิอากาศเข้า', '°C', temp);
  def('10', 2, 'ปริมาณอากาศเข้า (MAF)', 'g/s', (a, b) => word(a, b) / 100, 1);
  def('11', 1, 'ตำแหน่งลิ้นเร่ง', '%', pct);
  ['14', '15', '16', '17', '18', '19', '1A', '1B'].forEach((p, i) =>
    def(p, 2, 'ออกซิเจนเซนเซอร์ B' + (i < 4 ? 1 : 2) + 'S' + (i % 4 + 1), 'V', a => a / 200, 2));
  def('1F', 2, 'เวลาตั้งแต่สตาร์ท', 'วินาที', word);
  def('21', 2, 'ระยะทางตั้งแต่ไฟเครื่องติด', 'km', word);
  def('22', 2, 'แรงดันรางน้ำมัน (เทียบท่อไอดี)', 'kPa', (a, b) => word(a, b) * 0.079);
  def('23', 2, 'แรงดันรางคอมมอนเรล / หัวฉีดตรง', 'kPa', (a, b) => word(a, b) * 10);
  def('2C', 1, 'คำสั่งเปิด EGR', '%', pct);
  def('2D', 1, 'EGR คลาดจากคำสั่ง', '%', trim, 1);
  def('2E', 1, 'คำสั่งระบายไอน้ำมัน', '%', pct);
  def('2F', 1, 'น้ำมันในถัง', '%', pct);
  def('30', 1, 'รอบอุ่นเครื่องหลังลบโค้ด', 'ครั้ง', a => a);
  def('31', 2, 'ระยะทางหลังลบโค้ด', 'km', word);
  def('33', 1, 'แรงดันบรรยากาศ', 'kPa', a => a);
  ['3C', '3D', '3E', '3F'].forEach((p, i) =>
    def(p, 2, 'อุณหภูมิแคต B' + (i % 2 + 1) + 'S' + (i < 2 ? 1 : 2), '°C', (a, b) => word(a, b) / 10 - 40));
  def('42', 2, 'ไฟเลี้ยงกล่อง ECU', 'V', (a, b) => word(a, b) / 1000, 1);
  def('43', 2, 'โหลดสัมบูรณ์', '%', (a, b) => word(a, b) * 100 / 255);
  def('44', 2, 'ส่วนผสมเป้าหมาย (λ)', 'λ', (a, b) => word(a, b) * 2 / 65536, 2);
  def('45', 1, 'ลิ้นเร่งสัมพัทธ์', '%', pct);
  def('46', 1, 'อุณหภูมิอากาศภายนอก', '°C', temp);
  def('47', 1, 'ตำแหน่งลิ้นเร่ง B', '%', pct);
  def('49', 1, 'ตำแหน่งคันเร่ง D', '%', pct);
  def('4A', 1, 'ตำแหน่งคันเร่ง E', '%', pct);
  def('4C', 1, 'คำสั่งเปิดลิ้นเร่ง', '%', pct);
  def('4D', 2, 'เวลาเดินเครื่องตั้งแต่ไฟเครื่องติด', 'นาที', word);
  def('4E', 2, 'เวลาตั้งแต่ลบโค้ด', 'นาที', word);
  def('52', 1, 'สัดส่วนเอทานอล', '%', pct);
  def('59', 2, 'แรงดันรางน้ำมัน (สัมบูรณ์)', 'kPa', (a, b) => word(a, b) * 10);
  def('5A', 1, 'คันเร่งสัมพัทธ์', '%', pct);
  def('5B', 1, 'แบตไฮบริดคงเหลือ', '%', pct);
  def('5C', 1, 'อุณหภูมิน้ำมันเครื่อง', '°C', temp);
  def('5D', 2, 'จังหวะฉีดน้ำมัน', '°', (a, b) => word(a, b) / 128 - 210, 1);
  def('5E', 2, 'อัตราใช้น้ำมัน', 'L/h', (a, b) => word(a, b) / 20, 1);
  def('61', 1, 'แรงบิดที่คนขับต้องการ', '%', a => a - 125);
  def('62', 1, 'แรงบิดเครื่องจริง', '%', a => a - 125);
  def('63', 2, 'แรงบิดอ้างอิงของเครื่อง', 'Nm', word);
  def('78', 9, 'อุณหภูมิไอเสีย (EGT) แบงก์ 1', '°C', (s, ...d) => {
    for (let i = 0; i < 4; i++) if (s & (1 << i)) return word(d[i * 2], d[i * 2 + 1]) / 10 - 40;
    return null;
  });
  def('A6', 4, 'เลขไมล์', 'km', (a, b, c, d) => (a * 16777216 + b * 65536 + c * 256 + d) / 10, 1);

  function applyPid(pid, hex) {
    const d = PIDS[pid], data = bytes(hex);
    return d && data.length >= d.n ? d.f(...data) : null;
  }
  function decodePid(raw, pid) {
    const msg = toMessages(raw).find(m => m.startsWith('41' + pid));
    return msg ? applyPid(pid, msg.slice(4)) : null;
  }
  // Mode 02 replies carry a frame number between the PID and the data.
  function decodeFrame(raw, pid) {
    const msg = toMessages(raw).find(m => m.startsWith('42' + pid));
    return msg ? applyPid(pid, msg.slice(6)) : null;
  }

  function supportedFrom(raw, base, mode = '41') {
    const at = mode === '42' ? 6 : 4;
    const set = new Set();
    for (const msg of toMessages(raw)) {
      if (!msg.startsWith(mode + base) || msg.length < at + 8) continue;
      const v = parseInt(msg.slice(at, at + 8), 16);
      for (let i = 0; i < 32; i++) {
        if ((v >>> (31 - i)) & 1) set.add((parseInt(base, 16) + i + 1).toString(16).toUpperCase().padStart(2, '0'));
      }
    }
    return set;
  }

  /* ---------- fault codes and vehicle data ---------- */
  function decodeDtc(w) {
    const a = parseInt(w.slice(0, 2), 16);
    return 'PCBU'[a >> 6] + ((a >> 4) & 3) + (a & 15).toString(16).toUpperCase() + w.slice(2, 4);
  }

  // CAN replies carry a count byte after 43/47/4A; older buses send three codes per line.
  function parseDtcs(raw, head, isCan) {
    const found = [];
    for (const msg of toMessages(raw)) {
      if (!msg.startsWith(head)) continue;
      let body = msg.slice(2);
      if (isCan) body = body.slice(2, 2 + (parseInt(body.slice(0, 2), 16) || 0) * 4);
      for (let i = 0; i + 4 <= body.length; i += 4) {
        const w = body.slice(i, i + 4);
        if (w !== '0000') found.push(decodeDtc(w));
      }
    }
    return [...new Set(found)];
  }

  function parseStatus(raw) {
    const msgs = toMessages(raw).filter(m => m.startsWith('4101') && m.length >= 6);
    if (!msgs.length) return null;
    let mil = false, count = 0;
    for (const m of msgs) { const a = parseInt(m.slice(4, 6), 16); mil = mil || !!(a & 0x80); count += a & 0x7f; }
    return { mil, count };
  }

  // Self-test monitors from PID 01: which ones the car has, and which have finished.
  const SPARK = ['แคตตาไลติก', 'ฮีตเตอร์แคต', 'ระบบไอน้ำมัน (EVAP)', 'อากาศเสริมท่อไอเสีย', 'กรองเขม่าเบนซิน (GPF)', 'ออกซิเจนเซนเซอร์', 'ฮีตเตอร์ออกซิเจนเซนเซอร์', 'EGR / วาล์วแปรผัน'];
  const DIESEL = ['แคต NMHC', 'ระบบบำบัด NOx / SCR', null, 'แรงดันบูสต์', null, 'เซนเซอร์ไอเสีย', 'กรองเขม่า DPF', 'EGR / วาล์วแปรผัน'];
  function parseReadiness(raw) {
    const msgs = toMessages(raw).filter(m => m.startsWith('4101') && m.length >= 12);
    if (!msgs.length) return null;
    const found = new Map();
    let diesel = false;
    const add = (name, has, incomplete) => { if (name && has) found.set(name, !!found.get(name) || !!incomplete); };
    for (const m of msgs) {
      const [, b, c, d] = bytes(m.slice(4, 12));
      const comp = !!(b & 8);
      diesel = diesel || comp;
      add('จุดระเบิดพลาด (Misfire)', b & 1, b & 16);
      add('ระบบเชื้อเพลิง', b & 2, b & 32);
      add('อุปกรณ์ทั่วไป', b & 4, b & 64);
      (comp ? DIESEL : SPARK).forEach((name, i) => add(name, c & (1 << i), d & (1 << i)));
    }
    return { diesel, monitors: [...found].map(([name, incomplete]) => ({ name, ready: !incomplete })) };
  }

  function parseVin(raw) {
    const hex = toMessages(raw).filter(m => m.startsWith('4902')).map(m => m.slice(6)).join('');
    const text = bytes(hex).filter(b => b > 32 && b < 127).map(b => String.fromCharCode(b)).join('');
    return text.length >= 17 ? text.slice(-17) : null;
  }

  // Other mode 09 items: fixed-size records, one long message on CAN, several short ones elsewhere.
  function parseRecords(raw, pid, size) {
    const hex = toMessages(raw).filter(m => m.startsWith('49' + pid)).map(m => m.slice(6)).join('');
    const out = [];
    for (let i = 0; i + 2 <= hex.length; i += size * 2) out.push(hex.slice(i, i + size * 2));
    return out;
  }
  const parseText = (raw, pid, size) => [...new Set(parseRecords(raw, pid, size).map(h => printable(bytes(h))).filter(Boolean))];
  const parseCvn = raw => [...new Set(parseRecords(raw, '06', 4).filter(h => h.length === 8))];

  // UDS service 19 02: three-byte code plus a status byte per entry.
  function parseUds(raw) {
    const msgs = toMessages(raw);
    const hit = msgs.find(m => m.startsWith('5902'));
    if (hit) {
      const dtcs = [];
      for (let i = 6; i + 8 <= hit.length; i += 8) {
        const w = hit.slice(i, i + 4), ftb = hit.slice(i + 4, i + 6), status = parseInt(hit.slice(i + 6, i + 8), 16);
        if (w !== '0000' && (status & 0x0d)) dtcs.push({ code: decodeDtc(w), ftb, status });
      }
      return { answered: true, supported: true, dtcs };
    }
    if (msgs.some(m => m.startsWith('7F19') && !m.startsWith('7F1978'))) return { answered: true, supported: false, dtcs: [] };
    return { answered: false, supported: false, dtcs: [] };
  }

  function parseVolt(raw) {
    const m = String(raw).match(/(\d{1,2}(?:\.\d+)?)\s*V/i);
    return m ? parseFloat(m[1]) : null;
  }

  /* ---------- ELM327 session ---------- */
  class Elm {
    constructor(link, log) {
      this.link = link;
      this.log = log || (() => {});
      this.buf = '';
      this.waiter = null;
      this.dirty = false;
      this.queue = Promise.resolve();
      link.onData(chunk => this.feed(chunk));
    }
    feed(chunk) {
      this.buf += chunk;
      const i = this.buf.indexOf('>');
      if (i >= 0 && this.waiter) {
        const text = this.buf.slice(0, i);
        this.buf = '';
        const done = this.waiter;
        this.waiter = null;
        done(text);
      }
    }
    async exchange(command, timeout) {
      if (this.dirty) { await sleep(400); this.dirty = false; }
      return new Promise((resolve, reject) => {
        this.buf = '';
        const timer = setTimeout(() => {
          this.waiter = null;
          this.dirty = true;
          this.log('!! หมดเวลารอ ' + command);
          reject(new Error('timeout'));
        }, timeout);
        this.waiter = text => {
          clearTimeout(timer);
          this.log('< ' + text.replace(/[\r\n]+/g, ' | ').trim());
          resolve(text);
        };
        this.log('> ' + command);
        Promise.resolve(this.link.write(command + '\r')).catch(err => {
          clearTimeout(timer);
          this.waiter = null;
          reject(err);
        });
      });
    }
    // Runs a group of commands with nothing else slipped in between them.
    exclusive(fn) {
      const p = this.queue.then(() => fn((command, timeout = 3000) => this.exchange(command, timeout)));
      this.queue = p.catch(() => {});
      return p;
    }
    // One command at a time; a reply ends at the ">" prompt.
    cmd(command, timeout) { return this.exclusive(send => send(command, timeout)); }
  }

  const BASE_SETTINGS = ['ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATAT1'];

  async function initAdapter(elm) {
    await elm.cmd('ATZ', 6000).catch(() => elm.cmd('ATZ', 6000));
    for (const c of [...BASE_SETTINGS, 'ATSP0']) await elm.cmd(c);
  }

  async function connectVehicle(elm) {
    const first = await elm.cmd('0100', 20000);
    const supported = supportedFrom(first, '00');
    if (!supported.size) return { ok: false, reason: (first.match(ERR_RE) || [''])[0] };
    for (const base of ['20', '40', '60', '80', 'A0']) {
      if (!supported.has(base)) break;
      for (const p of supportedFrom(await elm.cmd('01' + base), base)) supported.add(p);
    }
    const proto = (toLines(await elm.cmd('ATDPN'))[0] || '').replace(/^A(?=.)/, '');
    const car = { ok: true, supported, proto, isCan: /^[6-9ABC]$/.test(proto), fast: false, fuelType: null };
    // ELM327 1.2+ can stop after the first reply ("010C1"), which is much quicker.
    if (supported.has('0C')) car.fast = toMessages(await elm.cmd('010C1').catch(() => '')).some(m => m.startsWith('410C'));
    if (supported.has('51')) {
      const m = toMessages(await elm.cmd('0151').catch(() => '')).find(x => x.startsWith('4151'));
      if (m) car.fuelType = parseInt(m.slice(4, 6), 16);
    }
    return car;
  }

  async function readPid(elm, car, pid) {
    const fast = car.fast && PIDS[pid] && PIDS[pid].n <= 5;
    return decodePid(await elm.cmd('01' + pid + (fast ? '1' : '')), pid);
  }

  const FREEZE_PIDS = ['04', '05', '06', '07', '08', '09', '0A', '0B', '0C', '0D', '0E', '0F', '10', '11', '1F', '23', '2F', '33', '42', '49', '5C'];
  const quiet = () => '';

  // The snapshot the engine computer saved when it set its code.
  async function readFreeze(send) {
    const msg = toMessages(await send('020200', 5000).catch(quiet)).find(m => m.startsWith('4202'));
    if (!msg || msg.length < 10 || msg.slice(6, 10) === '0000') return null;
    const sup = supportedFrom(await send('020000', 5000).catch(quiet), '00', '42');
    for (const base of ['20', '40']) {
      if (!sup.has(base)) break;
      for (const p of supportedFrom(await send('02' + base + '00', 5000).catch(quiet), base, '42')) sup.add(p);
    }
    const values = [];
    for (const pid of FREEZE_PIDS) {
      if (!sup.has(pid)) continue;
      const v = decodeFrame(await send('02' + pid + '00', 5000).catch(quiet), pid);
      if (v != null) values.push({ pid, v });
    }
    return { code: decodeDtc(msg.slice(6, 10)), values };
  }

  // Full engine-computer check. Run inside elm.exclusive().
  async function scanEngine(send, car) {
    const stat = await send('0101', 8000);
    const status = parseStatus(stat), readiness = parseReadiness(stat);
    const rawStored = await send('03', 10000);
    const answered = toMessages(rawStored).some(m => m.startsWith('43'))
      || (/NO ?DATA/i.test(rawStored) && !!status && status.count === 0);
    if (!answered) throw new Error('no reply');
    const stored = parseDtcs(rawStored, '43', car.isCan);
    const rawPending = await send('07', 10000).catch(quiet);
    const pending = parseDtcs(rawPending, '47', car.isCan).filter(c => !stored.includes(c));
    const rawPerm = await send('0A', 10000).catch(quiet);
    // null means the car does not report permanent codes at all
    const permanent = toMessages(rawPerm).some(m => m.startsWith('4A')) ? parseDtcs(rawPerm, '4A', car.isCan) : null;
    const freeze = await readFreeze(send);
    const vin = parseVin(await send('0902', 8000).catch(quiet));
    return { time: Date.now(), status, readiness, stored, pending, permanent, freeze, vin };
  }

  async function readInfo(send, car) {
    const one = async c => send(c, 8000).catch(quiet);
    const value = async pid => (car.supported.has(pid) ? decodePid(await one('01' + pid), pid) : null);
    const line = async c => String(await one(c)).replace(/[\r\n>]+/g, ' ').trim();
    const info = {};
    info.vin = parseVin(await one('0902'));
    info.calid = parseText(await one('0904'), '04', 16);
    info.cvn = parseCvn(await one('0906'));
    info.ecu = parseText(await one('090A'), '0A', 20);
    for (const [key, pid] of [['milKm', '21'], ['clearKm', '31'], ['warmups', '30'], ['milMin', '4D'], ['clearMin', '4E'], ['runSec', '1F'], ['odo', 'A6']]) info[key] = await value(pid);
    info.adapter = await line('ATI');
    info.protocol = await line('ATDP');
    return info;
  }

  /* ---------- other modules (Ford / Mazda addresses on the high-speed bus) ---------- */
  const MODULES = [
    ['7E0', 'PCM', 'กล่องเครื่องยนต์'], ['7E1', 'TCM', 'กล่องเกียร์'], ['760', 'ABS', 'เบรก ABS / ควบคุมการทรงตัว'],
    ['737', 'RCM', 'ถุงลมนิรภัย / เข็มขัด'], ['720', 'IPC', 'หน้าปัด'], ['726', 'BCM', 'ระบบตัวถัง'],
    ['730', 'PSCM', 'พวงมาลัยไฟฟ้า'], ['733', 'HVAC', 'ระบบแอร์'], ['736', 'PAM', 'เซนเซอร์ช่วยจอด'],
    ['706', 'IPMA', 'กล้องหน้า'], ['703', 'AWD', 'ขับเคลื่อนสี่ล้อ'], ['716', 'GWM', 'เกตเวย์'],
    ['7D0', 'APIM', 'จอกลาง / SYNC'], ['724', 'SCCM', 'ก้านพวงมาลัย']
  ];

  // Read-only: asks each module for its codes (19 02). Run inside elm.exclusive().
  async function scanModules(send, proto, progress = () => {}) {
    const results = [];
    const restore = async () => {
      for (const c of ['ATD', ...BASE_SETTINGS, 'ATSP' + proto]) await send(c);
    };
    try {
      for (const c of ['ATSP' + proto, 'ATAT0', 'ATST96']) await send(c);
      for (let i = 0; i < MODULES.length; i++) {
        const [tx, short, name] = MODULES[i];
        progress(i, MODULES.length, name);
        const rx = (parseInt(tx, 16) + 8).toString(16).toUpperCase();
        for (const c of ['ATSH' + tx, 'ATCRA' + rx, 'ATFCSH' + tx, 'ATFCSD300000', 'ATFCSM1']) await send(c);
        let raw = await send('19020D', 8000);
        let reply = parseUds(raw);
        if (!reply.answered && /7F ?19 ?78/i.test(raw)) {   // "still working": wait longer
          await send('ATSTFF');
          raw = await send('19020D', 10000);
          reply = parseUds(raw);
          await send('ATST96');
        }
        results.push({ short, name, ...reply });
      }
    } finally {
      await restore();
    }
    return results;
  }

  /* ---------- links ---------- */
  const BLE_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    '0000fff0-0000-1000-8000-00805f9b34fb',
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
  ];
  const NAME_PREFIXES = ['vLink', 'VLink', 'VLINK', 'V-LINK', 'Vlink', 'Android-Vlink', 'IOS-Vlink'];

  function bleLink(device, rx, tx) {
    let handler = () => {};
    const decoder = new TextDecoder();
    const onValue = e => handler(decoder.decode(e.target.value));
    const onDrop = [];
    return {
      name: device.name || 'BLE',
      onData(fn) { handler = fn; },
      onClose(fn) { onDrop.push(fn); device.addEventListener('gattserverdisconnected', fn); },
      async start() { rx.addEventListener('characteristicvaluechanged', onValue); await rx.startNotifications(); },
      async stop() {
        rx.removeEventListener('characteristicvaluechanged', onValue);
        try { await rx.stopNotifications(); } catch (e) { /* already gone */ }
      },
      async write(s) {
        const data = new TextEncoder().encode(s);
        for (let i = 0; i < data.length; i += 20) {
          const part = data.slice(i, i + 20);
          if (tx.properties.writeWithoutResponse && tx.writeValueWithoutResponse) await tx.writeValueWithoutResponse(part);
          else if (tx.writeValueWithResponse) await tx.writeValueWithResponse(part);
          else await tx.writeValue(part);
        }
      },
      async close() {
        onDrop.forEach(fn => device.removeEventListener('gattserverdisconnected', fn));
        await this.stop();
        if (device.gatt.connected) device.gatt.disconnect();
      }
    };
  }

  // Passing a device that was chosen earlier reconnects without showing the picker.
  async function openBle({ log, showAll, device }) {
    if (!device) {
      const options = showAll
        ? { acceptAllDevices: true, optionalServices: BLE_SERVICES }
        : { filters: NAME_PREFIXES.map(namePrefix => ({ namePrefix })), optionalServices: BLE_SERVICES };
      device = await navigator.bluetooth.requestDevice(options);
      log('BLE เลือกอุปกรณ์: ' + (device.name || '(ไม่มีชื่อ)'));
    }
    const server = await device.gatt.connect();
    const pairs = [];
    for (const uuid of BLE_SERVICES) {
      let chars;
      try { chars = await (await server.getPrimaryService(uuid)).getCharacteristics(); } catch (e) { continue; }
      log('BLE พบ service ' + uuid);
      const rxs = chars.filter(c => c.properties.notify || c.properties.indicate);
      const txs = chars.filter(c => c.properties.write || c.properties.writeWithoutResponse);
      for (const rx of rxs) for (const tx of txs) pairs.push({ uuid, rx, tx });
    }
    // Try each candidate channel until one answers ATI.
    for (const { uuid, rx, tx } of pairs) {
      const link = bleLink(device, rx, tx);
      try {
        await link.start();
        const reply = await new Elm(link, log).cmd('ATI', 2500);
        if (reply.trim()) { link.reopen = () => openBle({ log, device }); return link; }
      } catch (e) {
        log('ช่อง ' + uuid.slice(0, 8) + ' ใช้ไม่ได้: ' + e.message);
      }
      await link.stop();
    }
    if (device.gatt.connected) device.gatt.disconnect();
    throw new Error('NO_CHANNEL');
  }

  // Bluetooth Classic serial port (the adapter must be paired in the OS first).
  async function openSerial({ log, port }) {
    if (!port) port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    log('เปิดพอร์ต serial แล้ว');
    let handler = () => {}, closeFn = () => {}, closing = false;
    const writer = port.writable.getWriter();
    const reader = port.readable.getReader();
    const decoder = new TextDecoder();
    const loop = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) handler(decoder.decode(value, { stream: true }));
        }
      } catch (e) {
        log('อ่านพอร์ตไม่ได้: ' + e.message);
      } finally {
        reader.releaseLock();
        if (!closing) closeFn();
      }
    })();
    return {
      name: 'vLinker',
      reopen: () => openSerial({ log, port }),
      onData(fn) { handler = fn; },
      onClose(fn) { closeFn = fn; },
      write: s => writer.write(new TextEncoder().encode(s)),
      async close() {
        closing = true;
        try { await reader.cancel(); } catch (e) { /* already closed */ }
        await loop;
        try { writer.releaseLock(); } catch (e) { /* ignore */ }
        try { await port.close(); } catch (e) { /* ignore */ }
      }
    };
  }

  /* ---------- tool maths ---------- */
  class Trip {
    constructor(saved) { Object.assign(this, { km: 0, secs: 0, moving: 0, max: 0, maxRpm: 0, liters: 0, fuelKm: 0, hasFuel: false }, saved); this.last = null; this.lastRate = null; }
    speed(t, v) {
      if (v == null) { this.last = null; return; }
      if (this.last) {
        const dt = Math.min(5, (t - this.last.t) / 1000), km = (this.last.v + v) / 2 * dt / 3600;
        this.km += km; this.secs += dt;
        if (this.lastRate) this.fuelKm += km;
        if (v > 0) this.moving += dt;
      }
      this.last = { t, v };
      if (v > this.max) this.max = v;
    }
    rpm(v) { if (v > this.maxRpm) this.maxRpm = v; }
    fuel(t, rate) {
      if (rate == null) { this.lastRate = null; return; }
      if (this.lastRate) this.liters += (this.lastRate.r + rate) / 2 * Math.min(10, (t - this.lastRate.t) / 1000) / 3600;
      this.lastRate = { t, r: rate };
      this.hasFuel = true;
    }
    get avg() { return this.secs > 0 ? this.km / (this.secs / 3600) : 0; }
    get kmPerL() { return this.liters > 0.05 && this.fuelKm > 0.5 ? this.fuelKm / this.liters : null; }
    toJSON() { const { km, secs, moving, max, maxRpm, liters, fuelKm, hasFuel } = this; return { km, secs, moving, max, maxRpm, liters, fuelKm, hasFuel }; }
  }

  // 0-100 timer. Armed only after the car has been standing still.
  class Accel {
    constructor() { this.reset(); }
    reset() { this.state = 'stop'; this.start = 0; this.prev = null; this.splits = {}; this.now = 0; }
    add(t, v) {
      if (v == null) return;
      const p = this.prev;
      this.prev = { t, v };
      if (this.state === 'done') return;
      if (this.state === 'stop') { if (v === 0) this.state = 'ready'; return; }
      if (this.state === 'ready') {
        if (v === 0 || !p) return;
        this.state = 'run';
        this.start = (p.t + t) / 2;
        this.splits = {};
      }
      if (v === 0) { this.state = 'ready'; return; }
      this.now = (t - this.start) / 1000;
      for (const target of [30, 60, 80, 100]) {
        if (this.splits[target] != null || v < target || !p || v <= p.v) continue;
        this.splits[target] = (p.t + (target - p.v) / (v - p.v) * (t - p.t) - this.start) / 1000;
      }
      if (this.splits[100] != null) { this.state = 'done'; this.now = this.splits[100]; }
    }
  }

  function assessBattery(v, running) {
    if (v == null) return null;
    if (running) {
      if (v > 15.1) return { level: 'bad', text: 'ไฟชาร์จสูงเกินไป ให้ช่างเช็คไดชาร์จ' };
      if (v >= 13.2) return { level: 'ok', text: 'ไดชาร์จทำงานปกติ' };
      if (v >= 12.4) return { level: 'warn', text: 'แรงดันชาร์จค่อนข้างต่ำ รถบางรุ่นลดการชาร์จเองเป็นช่วงๆ ถ้าต่ำตลอดควรเช็คไดชาร์จ' };
      return { level: 'bad', text: 'เหมือนไฟไม่ชาร์จ เช็คไดชาร์จ สายพาน และขั้วแบต' };
    }
    if (v >= 12.5) return { level: 'ok', text: 'แบตมีไฟดี' };
    if (v >= 12.2) return { level: 'warn', text: 'ไฟแบตเริ่มพร่อง ควรขับให้นานขึ้นหรือชาร์จแบต' };
    return { level: 'bad', text: 'แบตอ่อน เสี่ยงสตาร์ทไม่ติด' };
  }

  function findAlerts(s, cfg) {
    const out = [];
    if (!cfg.alerts) return out;
    if (s.coolant != null && s.coolant >= cfg.coolantMax) out.push({ id: 'coolant', level: 'bad', text: 'น้ำหล่อเย็นร้อน ' + Math.round(s.coolant) + '°C หาที่จอดพักแล้วเช็ค' });
    if (s.cvt != null && s.cvt >= 110) out.push({ id: 'cvt', level: 'bad', text: 'น้ำมันเกียร์ร้อน ' + Math.round(s.cvt) + '°C ผ่อนคันเร่ง หาที่จอดพัก' });
    if (s.volt != null && s.lowStreak >= 3) out.push({ id: 'volt-low', level: 'bad', text: 'ไฟชาร์จต่ำ ' + s.volt.toFixed(1) + 'V ขณะเครื่องติด' });
    if (s.volt != null && s.volt > 15.2) out.push({ id: 'volt-high', level: 'bad', text: 'ไฟชาร์จสูง ' + s.volt.toFixed(1) + 'V' });
    if (cfg.speedMax > 0 && s.speed != null && s.speed > cfg.speedMax) out.push({ id: 'speed', level: 'warn', text: 'ความเร็วเกิน ' + cfg.speedMax + ' km/h' });
    return out;
  }

  // Fuel flow from the air-flow sensor; only meaningful for petrol engines, which run near a fixed mixture.
  const litersPerHour = maf => maf * 3600 / (14.1 * 745);

  // Rough HP/torque estimate from airflow + engine speed. Uses the same petrol-only
  // air:fuel assumption as litersPerHour above (diesels don't hold a fixed ratio, so
  // this isn't meaningful for them - the caller should check fuel type first). This is
  // a trend indicator for comparing against yourself, not a dyno-accurate number.
  const BSFC_LB_PER_HP_HR = 0.45; // typical naturally-aspirated petrol engine, brake-specific fuel consumption
  function estimatePower(maf, rpm) {
    if (maf == null || rpm == null || rpm < 300) return null;
    const fuelGPerHr = (maf / 14.1) * 3600;   // same air:fuel ratio assumption as litersPerHour
    const fuelLbPerHr = fuelGPerHr / 453.592;
    const hp = fuelLbPerHr / BSFC_LB_PER_HP_HR;
    const torque = hp * 7121 / rpm;           // Nm; from hp = torque(Nm) * rpm / 7121
    return { hp, torque };
  }

  function toCsv(header, rows) {
    const q = s => (/[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    return '\ufeff' + [header, ...rows].map(r => r.map(x => q(x == null ? '' : String(x))).join(',')).join('\r\n');
  }

  // "3.0.0" -> 30000, so that releases can be compared.
  const versionCode = v => String(v).split('.').reduce((n, part) => n * 100 + (parseInt(part, 10) || 0), 0);

  root.OBD = {
    ERR_RE, sleep, toLines, toMessages, PIDS, decodePid, decodeFrame, supportedFrom, decodeDtc, parseDtcs, parseStatus,
    parseReadiness, parseVin, parseText, parseCvn, parseUds, parseVolt, Elm, initAdapter, connectVehicle, readPid,
    scanEngine, readInfo, scanModules, MODULES, openBle, openSerial, Trip, Accel, assessBattery, findAlerts, litersPerHour, toCsv,
    estimatePower, BASE_SETTINGS, versionCode
  };
})(typeof window !== 'undefined' ? window : globalThis);
