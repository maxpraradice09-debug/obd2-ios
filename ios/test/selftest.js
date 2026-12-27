// Simulator build only: plays through the app against ios/test/fake_car.js, then reports what it saw.
// Run twice: the second time checks that the adapter and settings of the first were kept.
(async () => {
  const post = (m, v) => window.webkit.messageHandlers.obd.postMessage({ m, a: [v] });
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const $ = id => document.getElementById(id);
  const until = async (test, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(250)) { const v = test(); if (v) return v; }
    return null;
  };
  const report = { steps: [] };
  const step = (name, ok, seen) => report.steps.push({ name, ok: !!ok, seen: String(seen || '').slice(0, 200) });
  const shot = async name => { post('testShot', name); await wait(1500); };
  const live = () => $('statusText').textContent === 'ต่อรถแล้ว' && /^\d+$/.test($('v-rpm').textContent.trim());
  const saved = () => JSON.parse(localStorage.getItem('obd.settings') || '{}').device;
  try {
    await wait(3000);
    report.ua = navigator.userAgent;
    report.opensCodeDatabase = !!window.DecompressionStream;
    if (saved()) {
      step('second start: the adapter is remembered', $('btnConnect').textContent.startsWith('เชื่อมต่อ กล่อง WiFi'), $('btnConnect').textContent);
      await shot('5-second-start');
      $('btnConnect').click();
      step('second start: connects without searching', await until(live, 30000) && $('picker').hidden, $('statusText').textContent);
      await wait(2000);
    } else {
      await shot('1-home');
      $('btnConnect').click();
      const item = () => [...document.querySelectorAll('#pickList .item')].find(e => e.textContent.includes('127.0.0.1'));
      step('search finds the pretend WiFi adapter', await until(item, 30000), $('pickList').textContent);
      step('search ends', await until(() => !$('pState').classList.contains('busy'), 30000), $('pStateText').textContent);
      await shot('2-search');
      if (item()) item().click();
      step('connects and reads the car', await until(live, 30000), $('statusText').textContent + ' rpm=' + $('v-rpm').textContent);
      await wait(3000);
      await shot('3-dashboard');
      document.querySelector('[data-tab=codes]').click();
      $('btnScan').click();
      step('reads fault codes', await until(() => document.querySelectorAll('#codeList .code-card').length, 30000),
        $('codeList').textContent);
      await wait(1000);
      await shot('4-codes');
      step('keeps the adapter', saved(), saved());
    }
  } catch (e) {
    step('script error', false, (e && (e.message + ' ' + e.stack)) || e);
  }
  post('testReport', JSON.stringify(report, null, 1));
})();
