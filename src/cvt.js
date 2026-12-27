/* Nissan CVT: reading the transmission module. This is not standard OBD, so the arrangement of the data
   is checked before anything is shown. Read-only: nothing is written to or cleared in the module.
   Field positions follow OBDb/Nissan-Juke (CC BY-SA 4.0); the temperature table is from Nissan's CVT service manual. */
(function (root) {
  'use strict';
  const O = root.OBD;
  const { toMessages, decodePid, parseDtcs, parseUds, parseVolt, BASE_SETTINGS } = O;

  // "ATF TEMP COUNT" -> °C
  const TEMP_TABLE = [[4, -30], [8, -20], [13, -10], [17, -5], [21, 0], [27, 5], [32, 10], [39, 15], [47, 20], [55, 25],
    [64, 30], [73, 35], [83, 40], [93, 45], [104, 50], [114, 55], [124, 60], [134, 65], [143, 70], [152, 75], [161, 80],
    [169, 85], [177, 90], [183, 95], [190, 100], [196, 105], [201, 110], [206, 115], [210, 120], [214, 125], [218, 130],
    [221, 135], [224, 140], [227, 145], [229, 150], [231, 155], [233, 160], [235, 165], [236, 170], [238, 175], [239, 180],
    [241, 190], [243, 200]];
  // Deterioration count at which Nissan's procedure calls for new fluid.
  const WEAR_LIMIT = 210000;

  function cvtTemp(count) {
    if (count == null || count < 4 || count > 243) return null;
    const i = TEMP_TABLE.findIndex(([c]) => c >= count);
    const [c1, t1] = TEMP_TABLE[i];
    if (c1 === count || i === 0) return t1;
    const [c0, t0] = TEMP_TABLE[i - 1];
    return t0 + (count - c0) * (t1 - t0) / (c1 - c0);
  }

  // Data block 21 01. Only the 80-byte arrangement has been matched against real replies; others differ.
  function parseCvtData(raw) {
    const msg = toMessages(raw).find(m => m.startsWith('6101'));
    if (!msg) return null;
    const d = (msg.slice(4).match(/../g) || []).map(h => parseInt(h, 16));
    if (d.length !== 78) return { known: false, length: d.length + 2 };
    const signed = v => (v > 127 ? v - 256 : v);
    const word = i => d[i] * 256 + d[i + 1];
    const bit = (i, mask) => !!(d[i] & mask);
    const slope = word(68);
    return {
      known: true, length: 80,
      speed: d[10], rpm: d[14] * 32, priRpm: d[12] * 32, secRpm: d[13] * 64, inputRpm: d[71] * 32, slip: signed(d[15]),
      ratio: d[16] / 100, targetRatio: d[31] / 100, torqueRatio: d[26] / 64,
      secP: d[27] * 25, priP: d[28] * 25, lineP: d[35] * 25, targetSecP: d[36] * 25, lockupP: signed(d[34]) * 10,
      step: d[33] - 30, targetStep: d[32] - 30,
      tempCount: d[29], temp: cvtTemp(d[29]), tempV: d[8] / 102, ignV: d[9] * 4 / 51,
      pedal: d[18] * 100 / 255, g: signed(d[17]) * 0.031, slope: (slope > 32767 ? slope - 65536 : slope) / 100,
      range: bit(53, 0x80) ? 'D' : bit(53, 0x40) ? 'N' : bit(53, 0x20) ? 'R' : bit(53, 0x10) ? 'P' : bit(53, 0x04) ? 'L' : null,
      brake: bit(53, 0x08), fullThrottle: bit(53, 0x02), idle: bit(53, 0x01), sport: bit(54, 0x80), manual: bit(54, 0x01),
      solenoids: [0, 1, 2].map(n => ({ command: word(40 + n * 2) / 1000, actual: word(46 + n * 2) / 1000 }))
    };
  }

  function parseCvtWear(raw) {
    const msg = toMessages(raw).find(m => m.startsWith('6103'));
    return msg && msg.length === 12 ? parseInt(msg.slice(4), 16) : null;
  }

  // One-byte temperature identifiers some modules also answer (223048, 22110C).
  function parseCvtDid(raw, did) {
    const msg = toMessages(raw).find(m => m.startsWith('62' + did));
    const value = msg && msg.length >= 8 ? parseInt(msg.slice(6, 8), 16) : 0;
    return value > 0 && value < 255 ? value - 40 : null;
  }

  // The fluid temperature and where it came from.
  function cvtTempNow(x) {
    if (x.data && x.data.known && x.data.temp != null) return { value: x.data.temp, source: 'ตารางในคู่มือ Nissan' };
    if (x.temp3048 != null) return { value: x.temp3048, source: 'คำสั่งสำรอง 223048' };
    if (x.temp110C != null) return { value: x.temp110C, source: 'คำสั่งสำรอง 22110C' };
    return null;
  }

  function cvtZone(t) {
    if (t == null) return null;
    if (t < 20) return { level: 'cold', text: 'เย็น', advice: 'น้ำมันยังเย็น ออกตัวเบาๆ ก่อน' };
    if (t < 50) return { level: 'cold', text: 'กำลังอุ่น', advice: '' };
    if (t < 90) return { level: 'ok', text: 'ปกติ', advice: '' };
    if (t < 110) return { level: 'warn', text: 'ร้อน', advice: 'เลี่ยงเร่งแรงและลากรอบ' };
    return { level: 'bad', text: 'ร้อนมาก', advice: 'ผ่อนคันเร่ง หาที่จอดพักให้เย็นลง' };
  }

  function cvtWear(n) {
    if (n == null) return null;
    if (n >= WEAR_LIMIT) return { level: 'bad', text: 'ถึงเกณฑ์เปลี่ยนน้ำมันเกียร์แล้ว' };
    if (n >= WEAR_LIMIT * 0.75) return { level: 'warn', text: 'ใกล้ถึงเกณฑ์' };
    return { level: 'ok', text: 'ยังไม่ถึงเกณฑ์' };
  }

  /* ---------- talking to the module (run all of these inside elm.exclusive) ---------- */
  async function openCvt(send, proto) {
    for (const c of ['ATSP' + proto, 'ATSH7E1', 'ATCRA7E9', 'ATFCSH7E1', 'ATFCSD300000', 'ATFCSM1', 'ATST96']) await send(c);
  }

  // Ends the diagnostic session and puts the adapter back to talking with the engine computer.
  async function closeCvt(send, proto) {
    await send('1081', 3000).catch(e => { if (e.message !== 'timeout') throw e; });
    for (const c of ['ATD', ...BASE_SETTINGS, 'ATSP' + proto]) await send(c);
  }

  // A command that gets no answer in time is an empty reply; a broken link still throws.
  const soft = (send, command, timeout) => send(command, timeout).catch(e => { if (e.message !== 'timeout') throw e; return ''; });

  // What the engine side says, read before switching over, to cross-check the transmission's numbers.
  async function readEngineSide(send) {
    return {
      rpm: decodePid(await soft(send, '010C', 3000), '0C'),
      speed: decodePid(await soft(send, '010D', 3000), '0D'),
      volt: parseVolt(await soft(send, 'ATRV', 3000))
    };
  }

  // One full look at the module, between openCvt and closeCvt.
  async function readCvt(send, engine) {
    const report = {
      time: Date.now(), answered: false, session: false, data: null, wear: null, temp3048: null, temp110C: null,
      codes: { read: false, stored: [], pending: [], permanent: [] }, doubts: [], raw: []
    };
    const ask = async (command, timeout = 5000) => {
      const reply = await soft(send, command, timeout);
      report.raw.push('> ' + command, '< ' + reply.replace(/[\r\n]+/g, ' | ').trim());
      if (toMessages(reply).length) report.answered = true;
      return reply;
    };
    const has = (reply, head) => toMessages(reply).some(m => m.startsWith(head));
    const codes = report.codes;
    const add = (list, found) => {
      for (const c of found) if (!codes.stored.includes(c) && !codes.pending.includes(c)) list.push(c);
    };

    const stored = await ask('03', 8000);
    if (has(stored, '43')) { codes.read = true; add(codes.stored, parseDtcs(stored, '43', true)); }
    const pending = await ask('07');
    if (has(pending, '47')) add(codes.pending, parseDtcs(pending, '47', true));
    const permanent = await ask('0A');
    if (has(permanent, '4A')) codes.permanent = parseDtcs(permanent, '4A', true);
    const uds = parseUds(await ask('19020D', 8000));
    if (uds.answered && uds.supported) {
      codes.read = true;
      for (const d of uds.dtcs) add(d.status & 0x09 ? codes.stored : codes.pending, [d.code]);
    }

    report.session = has(await ask('10C0'), '50C0');
    report.data = parseCvtData(await ask('2101'));
    report.wear = parseCvtWear(await ask('2103'));
    report.temp3048 = parseCvtDid(await ask('223048'), '3048');
    report.temp110C = parseCvtDid(await ask('22110C'), '110C');

    const d = report.data;
    if (d && d.known && engine) {
      if (engine.volt != null && Math.abs(d.ignV - engine.volt) > 1.5) report.doubts.push('ไฟเลี้ยง');
      if (engine.rpm != null && Math.abs(d.rpm - engine.rpm) > 400) report.doubts.push('รอบเครื่อง');
      if (engine.speed != null && Math.abs(d.speed - engine.speed) > 10) report.doubts.push('ความเร็ว');
      if (d.temp == null) report.doubts.push('อุณหภูมิ');
    }
    return report;
  }

  // Refreshes the values that move, using whichever source answered the first time. null = nothing came back.
  async function pollCvt(send, report) {
    const next = { data: null, temp3048: null, temp110C: null };
    if (report.data && report.data.known) {
      next.data = parseCvtData(await soft(send, '2101', 5000));
      return next.data && next.data.known ? next : null;
    }
    const did = report.temp3048 != null ? '3048' : report.temp110C != null ? '110C' : null;
    if (!did) return null;
    next['temp' + did] = parseCvtDid(await soft(send, '22' + did, 5000), did);
    return next['temp' + did] == null ? null : next;
  }

  // The standard "clear fault codes" request (mode 04), sent to the gearbox module only. It leaves learned
  // values and the fluid wear counter as they are. Returns 'done', 'refused' or 'unknown'.
  async function clearTcm(send, proto) {
    try {
      await openCvt(send, proto);
      await send('ATAT0');
      await send('ATSTFF');
      const reply = toMessages(await soft(send, '04', 10000));
      if (reply.some(m => m.startsWith('44'))) return 'done';
      return reply.some(m => m.startsWith('7F04') && !m.startsWith('7F0478')) ? 'refused' : 'unknown';
    } finally {
      await closeCvt(send, proto);
    }
  }

  Object.assign(O, {
    CVT_WEAR_LIMIT: WEAR_LIMIT, cvtTemp, parseCvtData, parseCvtWear, parseCvtDid, cvtTempNow, cvtZone, cvtWear,
    openCvt, closeCvt, readEngineSide, readCvt, pollCvt, clearTcm
  });
})(typeof window !== 'undefined' ? window : globalThis);
