/* Dashboard styles: needle dials and a ring gauge, drawn as SVG. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const FROM = -135, SWEEP = 270;

  const node = (name, attrs, parent) => {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const write = (parent, x, y, cls, value) => {
    const t = node('text', { x, y, class: cls }, parent);
    t.textContent = value;
    return t;
  };
  // Degrees, zero at twelve o'clock, clockwise, around the middle of a 200-wide drawing.
  const at = (r, deg) => {
    const a = deg * Math.PI / 180;
    return [+(100 + r * Math.sin(a)).toFixed(2), +(100 - r * Math.cos(a)).toFixed(2)];
  };
  const arc = (r, from, to) => 'M' + at(r, from) + 'A' + r + ' ' + r + ' 0 ' + (to - from > 180 ? 1 : 0) + ' 1 ' + at(r, to);
  const shown = (v, digits) => (v == null ? '--' : v.toFixed(digits || 0));

  // A round dial with a needle. `zones` are [from, to, kind] coloured bands in the dial's own units.
  function dial(o) {
    const svg = node('svg', { viewBox: '0 0 200 200', class: 'dial ' + o.area + (o.mini ? ' mini' : ''), role: 'img', 'aria-label': o.name });
    const share = v => Math.max(0, Math.min(1, (v - o.min) / (o.max - o.min)));
    const angle = v => FROM + SWEEP * share(v);
    node('circle', { cx: 100, cy: 100, r: 97, class: 'g-face' }, svg);
    node('path', { d: arc(89, FROM, FROM + SWEEP), class: 'g-track' }, svg);
    for (const [from, to, kind] of o.zones || []) node('path', { d: arc(89, angle(from), angle(to)), class: 'g-zone ' + kind }, svg);
    const steps = Math.round((o.max - o.min) / o.major) * o.minor;
    for (let i = 0; i <= steps; i++) {
      const a = FROM + SWEEP * i / steps, main = i % o.minor === 0;
      const [x1, y1] = at(main ? 74 : 80, a), [x2, y2] = at(85, a);
      node('line', { x1, y1, x2, y2, class: main ? 'g-tick main' : 'g-tick' }, svg);
    }
    for (const v of o.labels || []) {
      const [x, y] = at(63, angle(v));
      write(svg, x, y, 'g-num', o.label ? o.label(v) : v);
    }
    if (!o.mini && o.title) write(svg, 100, 68, 'g-title', o.title);
    const big = write(svg, 100, o.mini ? 156 : 147, 'g-value', '--');
    const unit = write(svg, 100, o.mini ? 182 : 167, 'g-unit', o.mini ? o.title + ' ' + o.unit : o.unit);
    const needle = node('path', { d: o.mini ? 'M93 110L98.5 28H101.5L107 110Z' : 'M95.5 118L99.2 20H100.8L104.5 118Z', class: 'g-needle' }, svg);
    node('circle', { cx: 100, cy: 100, r: o.mini ? 12 : 10, class: 'g-cap' }, svg);
    const point = v => { needle.style.transform = 'rotate(' + (v == null ? FROM : angle(v)) + 'deg)'; };
    point(null);
    return {
      el: svg, big, unit,
      set(v) {
        point(v);
        if (!o.ownReadout) big.textContent = shown(v, o.digits);
        svg.classList.toggle('bad', v != null && !!o.bad && o.bad(v));
      }
    };
  }

  const speedDial = () => dial({
    area: 'main', name: 'ความเร็ว', min: 0, max: 220, major: 20, minor: 4, labels: [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220],
    unit: 'km/h'
  });
  const RED_RPM = 6000;
  const rpmDial = () => dial({
    area: 'a', name: 'รอบเครื่อง', mini: true, min: 0, max: 8000, major: 1000, minor: 2, zones: [[RED_RPM, 8000, 'red']],
    title: 'รอบ', unit: 'rpm', bad: v => v >= RED_RPM
  });
  const tempDial = (area, hot) => dial({
    area, name: 'น้ำหล่อเย็น', mini: true, min: 40, max: 130, major: 15, minor: 3,
    zones: [[40, 70, 'cool'], [70, Math.min(hot, 130), 'ok'], [Math.min(hot, 130), 130, 'red']],
    title: 'น้ำ', unit: '°C', bad: v => v >= hot
  });
  const voltDial = area => dial({
    area, name: 'แบตเตอรี่', mini: true, min: 8, max: 16, major: 2, minor: 4,
    zones: [[8, 11.8, 'red'], [11.8, 12.2, 'warn'], [12.2, 15.2, 'ok'], [15.2, 16, 'red']],
    title: 'แบต', unit: 'V', digits: 1, bad: v => v < 11.8 || v > 15.2
  });

  // Speed as a thick ring with the revs inside it.
  function ringGauge(hot) {
    const svg = node('svg', { viewBox: '0 0 200 192', class: 'ring main', role: 'img', 'aria-label': 'ความเร็วและรอบเครื่อง' });
    const grad = node('linearGradient', { id: 'ringPaint', x1: 0, y1: 1, x2: 1, y2: 0 }, node('defs', {}, svg));
    node('stop', { offset: 0, class: 'g-stop1' }, grad);
    node('stop', { offset: 1, class: 'g-stop2' }, grad);
    const band = (r, cls) => {
      node('path', { d: arc(r, FROM, FROM + SWEEP), class: cls + ' track' }, svg);
      const fill = node('path', { d: arc(r, FROM, FROM + SWEEP), class: cls }, svg);
      const length = r * SWEEP * Math.PI / 180;
      fill.style.strokeDasharray = length + ' ' + length;
      const set = share => {
        fill.style.strokeDashoffset = length * (1 - share);
        fill.style.opacity = share > 0.001 ? 1 : 0;
      };
      set(0);
      return { fill, set };
    };
    const outer = band(89, 'g-ring-speed'), inner = band(73, 'g-ring-rpm');
    outer.fill.setAttribute('stroke', 'url(#ringPaint)');
    const speed = write(svg, 100, 100, 'g-big', '--');
    write(svg, 100, 123, 'g-unit', 'km/h');
    const revs = write(svg, 100, 144, 'g-revs', '-- rpm');
    const temp = write(svg, 66, 180, 'g-chip', 'น้ำ --°');
    const volt = write(svg, 134, 180, 'g-chip', '-- V');
    return {
      el: svg,
      set(name, v) {
        if (name === 'speed') { speed.textContent = shown(v); outer.set(Math.min(1, (v || 0) / 220)); }
        if (name === 'rpm') {
          revs.textContent = shown(v) + ' rpm';
          inner.set(Math.min(1, (v || 0) / 8000));
          svg.classList.toggle('redline', v >= RED_RPM);
        }
        if (name === 'temp') { temp.textContent = 'น้ำ ' + shown(v) + '°'; temp.classList.toggle('bad', v != null && v >= hot); }
        if (name === 'volt') { volt.textContent = shown(v, 1) + ' V'; volt.classList.toggle('bad', v != null && (v < 11.8 || v > 15.2)); }
      }
    };
  }

  const STYLES = ['digital', 'classic', 'sport', 'ring'];

  // Draws a style into `box` and returns set(name, value) for speed, rpm, temp and volt.
  // The "digital" style is plain HTML that the app keeps itself, so nothing is drawn for it.
  function create(box, style, opts) {
    const hot = (opts && opts.coolantMax) || 105;
    box.textContent = '';
    box.className = 'gauges ' + style;
    if (style === 'ring') {
      const ring = ringGauge(hot);
      box.appendChild(ring.el);
      return { set: ring.set };
    }
    let parts;
    if (style === 'classic') parts = { speed: speedDial(), rpm: rpmDial(), temp: tempDial('b', hot), volt: voltDial('c') };
    else if (style === 'sport') {
      const tach = dial({
        area: 'main', name: 'รอบเครื่องและความเร็ว', min: 0, max: 8000, major: 1000, minor: 5, labels: [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000],
        label: v => v / 1000, zones: [[RED_RPM, 8000, 'red']], title: 'rpm × 1000', unit: 'km/h', ownReadout: true
      });
      tach.big.setAttribute('y', 151);
      tach.unit.setAttribute('y', 169);
      const revs = write(tach.el, 100, 186, 'g-revs', '-- rpm');
      parts = {
        rpm: { el: tach.el, set(v) { tach.set(v); revs.textContent = shown(v) + ' rpm'; tach.el.classList.toggle('redline', v >= RED_RPM); } },
        speed: { set(v) { tach.big.textContent = shown(v); } },
        temp: tempDial('b', hot), volt: voltDial('c')
      };
    } else return null;
    for (const p of Object.values(parts)) if (p.el) box.appendChild(p.el);
    return { set(name, v) { if (parts[name]) parts[name].set(v); } };
  }

  root.OBDDash = { STYLES, create };
})(typeof window !== 'undefined' ? window : globalThis);
