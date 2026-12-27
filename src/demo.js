/* Simulated adapter and car, so every screen can be tried without hardware. */
(function (root) {
  'use strict';

  root.OBD.demoLink = function demoLink() {
    let handler = () => {}, cleared = false, tcmCleared = false, header = '7DF';
    const start = Date.now();
    const hex = (v, n = 1) => Math.max(0, Math.round(v)).toString(16).toUpperCase().padStart(n * 2, '0').slice(-n * 2);
    const ascii = text => [...text].map(c => hex(c.charCodeAt(0))).join('');
    const bitmap = (base, pids) => {
      let v = 0;
      for (const p of pids) { const i = p - base - 1; if (i >= 0 && i < 32) v = (v | (1 << (31 - i))) >>> 0; }
      return v.toString(16).toUpperCase().padStart(8, '0');
    };
    // Long replies arrive the way CAN splits them: a length line, then numbered pieces.
    const multi = data => {
      if (data.length <= 14) return data;
      const out = [(data.length / 2).toString(16).toUpperCase().padStart(3, '0'), '0:' + data.slice(0, 12)];
      for (let i = 12, n = 1; i < data.length; i += 14, n++) out.push((n % 16).toString(16).toUpperCase() + ':' + data.slice(i, i + 14));
      return out.join('\r');
    };
    const has = [0x01, 0x04, 0x05, 0x06, 0x07, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x11, 0x1F, 0x20,
      0x21, 0x23, 0x2C, 0x2F, 0x30, 0x31, 0x33, 0x40, 0x42, 0x46, 0x49, 0x51, 0x5C, 0x5E, 0x60];
    const modules = {
      '7E0': '5902FF02990008', '760': '5902FF40341309', '737': '5902FF', '720': '5902FF', '726': '5902FFC1518708', '730': '5902FF'
    };

    function live(pid) {
      const t = (Date.now() - start) / 1000;
      const drive = Math.max(0, Math.sin(t / 5 + 0.6));
      const table = {
        '04': () => hex((18 + drive * 58) * 2.55), '05': () => hex(Math.min(89, 82 + t / 3) + 40),
        '06': () => hex(128 + Math.sin(t) * 3), '07': () => hex(131), '0B': () => hex(101 + drive * 118),
        '0C': () => hex((780 + drive * 2400 + Math.random() * 25) * 4, 2), '0D': () => hex(drive * 92),
        '0E': () => hex((8 + drive * 14 + 64) * 2), '0F': () => hex(38 + drive * 6 + 40), '10': () => hex((3.2 + drive * 41) * 100, 2),
        '11': () => hex((14 + drive * 46) * 2.55), '1F': () => hex(t + 420, 2), '21': () => hex(cleared ? 0 : 37, 2),
        '23': () => hex((3500 + drive * 9000) / 10, 2), '2C': () => hex((22 - drive * 14) * 2.55), '2F': () => hex(62 * 2.55),
        '30': () => hex(cleared ? 0 : 23), '31': () => hex(cleared ? 0 : 1240, 2), '33': () => hex(101),
        '42': () => hex(14100 + Math.random() * 100, 2), '46': () => hex(33 + 40), '49': () => hex((15 + drive * 50) * 2.55),
        '51': () => '01', '5C': () => hex(94 + 40), '5E': () => hex((0.9 + drive * 8.5) * 20, 2)
      };
      return table[pid] ? table[pid]() : null;
    }

    // The CVT module's 78-byte data block, with the fields the app reads.
    function cvtBlock() {
      const t = (Date.now() - start) / 1000, drive = Math.max(0, Math.sin(t / 5 + 0.6));
      const rpm = 780 + drive * 2400, ratio = 2.34 - drive * 1.6, b = new Array(78).fill(0);
      const set = (i, v) => { b[i] = v; };
      set(2, drive * 92); set(3, drive * 92); set(10, drive * 92);
      for (const i of [4, 5, 12, 14, 30, 71]) set(i, rpm / 32);
      set(13, rpm / ratio / 64);
      const count = Math.min(152, 112 + t * 0.8);
      set(29, count); set(8, (2.1 - count * 0.0085) * 102); set(9, 14.1 * 51 / 4);
      set(15, drive > 0.2 ? 12 : 127); set(16, ratio * 100); set(31, ratio * 100); set(18, drive * 150);
      set(27, 36 + drive * 100); set(36, 36 + drive * 100); set(28, 14 + drive * 70); set(35, 50 + drive * 120);
      set(32, 45 + drive * 60); set(33, 45 + drive * 60); set(34, drive > 0.2 ? 40 : 216);
      set(40, 2); set(41, 7); set(46, 2); set(47, 8); // solenoid currents, 0.519 and 0.520 A
      set(53, drive > 0.02 ? 0x80 : 0x18);
      return b.map(v => hex(v)).join('');
    }
    function transmission(c) {
      if (c === '03') return tcmCleared ? '4300' : '43011778';
      if (c === '04') { tcmCleared = true; return '44'; }
      if (c === '07') return '4700';
      if (c === '10C0') return '50C0';
      if (c === '1081') return '5081';
      if (c === '2101') return multi('6101' + cvtBlock());
      if (c === '2103') return '610300012906';
      return 'NO DATA';
    }

    function reply(c) {
      if (c === 'ATZ' || c === 'ATD') { header = '7DF'; return c === 'ATZ' ? 'ELM327 DEMO' : 'OK'; }
      if (c === 'ATI') return 'ELM327 DEMO';
      if (c === 'ATRV') return (14.0 + Math.random() * 0.2).toFixed(1) + 'V';
      if (c === 'ATDPN') return 'A6';
      if (c === 'ATDP') return 'AUTO, ISO 15765-4 (CAN 11/500)';
      if (c.startsWith('ATSH')) { header = c.slice(4); return 'OK'; }
      if (c.startsWith('AT')) return 'OK';
      if (header === '7E1' && c !== '19020D') return transmission(c);
      if (c === '19020D') return modules[header] ? multi(modules[header]) : 'NO DATA';
      if (/^01[0-9A-F]{2}1?$/.test(c)) {
        const pid = c.slice(2, 4);
        if (['00', '20', '40'].includes(pid)) return '41' + pid + bitmap(parseInt(pid, 16), has);
        if (pid === '60') return '416000000000';
        if (pid === '01') return cleared ? '410100076565' : '410182076504';
        const v = live(pid);
        return v == null ? 'NO DATA' : '41' + pid + v;
      }
      if (c === '03') return cleared ? '4300' : '430202990420';
      if (c === '07') return cleared ? '4700' : '47010087';
      if (c === '0A') return '4A010420';
      if (c === '04') { cleared = true; return '44'; }
      if (c === '020200') return cleared ? '4202000000' : '4202000299';
      if (c === '020000') return '420000' + bitmap(0, [0x02, 0x04, 0x05, 0x0B, 0x0C, 0x0D, 0x0F]);
      const frame = { '020400': '9A', '020500': '7E', '020B00': 'B4', '020C00': '2A30', '020D00': '48', '020F00': '56' }[c];
      if (frame) return '42' + c.slice(2, 4) + '00' + frame;
      if (c === '0902') return multi('490201' + ascii('DEMO0000000000000'));
      if (c === '0904') return multi('490401' + ascii('DEMO-CAL-0001\0\0\0'));
      if (c === '0906') return '4906011A2B3C4D';
      if (c === '090A') return multi('490A01' + ascii('ECM-DEMO\0\0\0\0\0\0\0\0\0\0\0\0'));
      return '?';
    }

    return {
      name: 'โหมดจำลอง',
      onData(fn) { handler = fn; },
      onClose() {},
      write(s) { const c = s.trim().toUpperCase(); setTimeout(() => handler(reply(c) + '\r\r>'), 15); },
      async close() {}
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
