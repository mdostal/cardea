{
  const D = JSON.parse(document.getElementById('data').textContent);
  const $ = (i) => document.getElementById(i);
  const h = (t, a, ...k) => {
    const e = document.createElement(t);
    for (const [n, v] of Object.entries(a || {}))
      n === 'class' ? (e.className = v) : n === 'style' ? (e.style.cssText = v) : e.setAttribute(n, v);
    e.append(
      ...k
        .flat()
        .filter((x) => x != null && x !== false)
        .map((x) => (typeof x === 'object' ? x : String(x))),
    );
    return e;
  };
  const S = (t, a, txt) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', t);
    for (const [n, v] of Object.entries(a)) e.setAttribute(n, v);
    if (txt != null) e.textContent = txt;
    return e;
  };
  const usd = (v, d) => (v == null ? 'n/a' : v < 0.01 && !d ? '$' + v.toFixed(4) : '$' + v.toFixed(d ?? 3));
  const short = (m) => (m.includes('/') ? m.split('/')[1] : m);
  const sec = (ms) => (ms == null ? 'n/a' : (ms / 1000).toFixed(2) + ' s');
  const num = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  const pickIds = new Set(D.profiles.map((p) => p.pick).filter(Boolean));
  /* every sentence the report says about the data is written by the builder (copy) and set as text, never as markup */
  for (const [id, text] of Object.entries(D.copy)) $(id).textContent = text;
  $('f-llm').textContent = D.llm.length;
  $('f-stt').textContent = D.stt.length;
  $('f-tts').textContent = D.tts.length;
  $('f-rt').textContent = D.rt.length;
  $('how-list').replaceChildren(...D.how.map((t) => h('li', {}, t)));
  $('profiles').replaceChildren(
    ...D.profiles.map((p) =>
      h(
        'li',
        {},
        h('b', {}, p.title + ': '),
        p.summary + ' ',
        p.pick ? `The pick is ${p.pick}.` : 'No model clears its bar in this run.',
      ),
    ),
  );
  const card = (r, p, t) =>
    h('div', { class: 'card' }, h('div', { class: 'role' }, r), h('div', { class: 'pick' }, p), h('p', {}, t));
  $('picks').replaceChildren(...D.picks.map((x) => card(x.role, x.pick, x.text)));

  /* hero scatter: answers in other words against cost per call */
  const tip = $('tip'),
    hero = $('hero'),
    svg = $('sc');
  const pts = D.llm.filter((x) => x.call > 0);
  function scatter() {
    const W = svg.clientWidth || 600,
      H = Math.max(300, Math.min(420, W * 0.62)),
      m = { l: 44, r: 16, t: 14, b: 40 };
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('height', H);
    if (!pts.length) {
      svg.replaceChildren();
      return;
    }
    const lx = Math.log10,
      lo = Math.floor(lx(Math.min(...pts.map((p) => p.call)))),
      hi = Math.ceil(lx(Math.max(...pts.map((p) => p.call)))),
      x0 = lo,
      x1 = Math.max(hi, lo + 1);
    const top = Math.max(...pts.map((p) => p.otherOf)) || 45;
    const X = (v) => m.l + ((lx(v) - x0) / (x1 - x0)) * (W - m.l - m.r),
      Y = (v) => H - m.b - (v / top) * (H - m.t - m.b);
    const g = [];
    [0, 0.33, 0.66, 1].forEach((f) => {
      const v = Math.round(top * f);
      g.push(
        S('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), stroke: '#ffffff', 'stroke-opacity': 0.14 }),
        S('text', { x: m.l - 8, y: Y(v) + 4, fill: '#b9c6e6', 'font-size': 12, 'text-anchor': 'end' }, v),
      );
    });
    for (let e = x0; e <= x1; e++)
      g.push(
        S(
          'text',
          { x: X(10 ** e), y: H - m.b + 18, fill: '#b9c6e6', 'font-size': 12, 'text-anchor': 'middle' },
          '$' + 10 ** e,
        ),
      );
    g.push(S('text', { x: W - m.r, y: H - 4, fill: '#b9c6e6', 'font-size': 12, 'text-anchor': 'end' }, '$ per call'));
    pts.forEach((p) => {
      const hi = pickIds.has(p.m);
      g.push(
        S('circle', {
          'data-i': D.llm.indexOf(p),
          cx: X(p.call),
          cy: Y(p.other),
          r: hi ? 7 : 5,
          fill: hi ? '#ff4d8d' : '#8fb3ff',
          stroke: '#0b1f4b',
          'stroke-width': 2,
        }),
      );
    });
    const lab = pts
      .filter((p) => pickIds.has(p.m))
      .map((p) => ({ n: p.m, cx: X(p.call), cy: Y(p.other) }))
      .sort((a, b) => a.cy - b.cy);
    let last = -1e9;
    lab.forEach((l) => {
      l.y = Math.max(l.cy + 4, last + 16);
      last = l.y;
    });
    const lx0 = lab.length ? Math.min(...lab.map((l) => l.cx)) - 18 : 0;
    lab.forEach((l) => {
      const tx = Math.max(m.l + 4, lx0);
      g.push(
        S('line', { x1: tx + 4, x2: l.cx - 8, y1: l.y - 4, y2: l.cy, stroke: '#ff4d8d', 'stroke-opacity': 0.7 }),
        S('text', { x: tx, y: l.y, fill: '#ffffff', 'font-size': 13, 'font-weight': 700, 'text-anchor': 'end' }, l.n),
      );
    });
    svg.replaceChildren(...g);
  }
  hero.addEventListener('pointermove', (e) => {
    const c = e.target.closest('circle');
    if (!c) {
      tip.style.display = 'none';
      return;
    }
    const p = D.llm[+c.dataset.i],
      r = hero.getBoundingClientRect();
    tip.replaceChildren(
      h('b', {}, p.m),
      h('br'),
      p.route,
      h('br'),
      `Other words ${num(p.other)}/${p.otherOf}, own ${num(p.own)}/${p.ownOf}`,
      h('br'),
      `${usd(p.call)} per call, ${p.p50} s per answer`,
    );
    tip.style.display = 'block';
    const x = e.clientX - r.left,
      y = e.clientY - r.top;
    tip.style.left = Math.max(0, Math.min(x + 12, r.width - 250)) + 'px';
    tip.style.top = y + 14 + 'px';
  });
  hero.addEventListener('pointerleave', () => (tip.style.display = 'none'));
  new ResizeObserver(scatter).observe(svg);

  /* bar rows */
  const row = (name, sub, pct, acc, val) =>
    h(
      'div',
      { class: 'row' },
      h('div', { class: 'nm' }, name, h('small', {}, sub)),
      h('div', { class: 'track' }, h('div', { class: 'fill' + (acc ? ' acc' : ''), style: `width:${pct}%` })),
      h('div', { class: 'num' }, val),
    );

  /* stacks */
  let smode = 'cost';
  function stacks() {
    const xs = D.stacks.filter((s) => s[smode] != null).sort((a, b) => a[smode] - b[smode]),
      mx = Math.max(1e-9, ...xs.map((s) => s[smode]));
    $('stackrows').replaceChildren(
      ...xs.map((s) =>
        row(
          s.name,
          s.parts.map(short).join(' + '),
          Math.max(1, (s[smode] / mx) * 100),
          s.kind === 'two',
          smode === 'cost' ? usd(s.cost) : s.wait.toFixed(2) + ' s',
        ),
      ),
    );
  }
  for (const [id, mode] of [
    ['b-cost', 'cost'],
    ['b-wait', 'wait'],
  ])
    $(id).addEventListener('click', () => {
      smode = mode;
      $('b-cost').setAttribute('aria-pressed', mode === 'cost');
      $('b-wait').setAttribute('aria-pressed', mode === 'wait');
      stacks();
    });
  stacks();

  /* language models */
  let lsort = 'q';
  const mini = (v, of) =>
    h('span', { class: 'mini' }, h('i', { style: `width:${Math.max(0, Math.min(100, of ? (v / of) * 100 : 0))}%` }));
  const td = (c, ...k) => h('td', c ? { class: c } : {}, ...k);
  const rank = (r) => (r == null ? '' : r.pick ? 'Pick' : r.eligible ? '#' + r.rank : 'below the bar');
  function llm() {
    const xs = [...D.llm].sort(
      lsort === 'q'
        ? (a, b) => b.own + b.other - (a.own + a.other) || a.p50 - b.p50
        : lsort === 'p50'
          ? (a, b) => a.p50 - b.p50
          : (a, b) => (a.call ?? 9) - (b.call ?? 9),
    );
    document
      .querySelector('#llmt tbody')
      .replaceChildren(
        ...xs.map((x) =>
          h(
            'tr',
            { class: pickIds.has(x.m) ? 'hi' : '' },
            td('', x.m),
            td('', x.route),
            td('n', num(x.own), mini(x.own, x.ownOf)),
            td('n', num(x.other), mini(x.other, x.otherOf)),
            td('n', num(x.claims)),
            td('n', x.err),
            td('n', `${x.p50} / ${x.p90} s`),
            td('n', usd(x.call)),
            td('', rank(x.fast)),
            td('', rank(x.deep)),
          ),
        ),
      );
  }
  document.querySelectorAll('[data-s]').forEach((b) =>
    b.addEventListener('click', () => {
      lsort = b.dataset.s;
      document.querySelectorAll('[data-s]').forEach((o) => o.setAttribute('aria-pressed', o === b));
      llm();
    }),
  );
  llm();

  /* transcribers */
  $('sttrows').replaceChildren(
    ...D.stt.map((s) =>
      row(
        short(s.m),
        `${s.p50 == null ? 'n/a' : s.p50 + ' s'}, ${usd(s.min)} a minute, ${s.wer == null ? 'n/a' : s.wer + '%'} words off`,
        s.of ? (s.kept / s.of) * 100 : 0,
        s.m === D.bestStt,
        `${s.kept}/${s.of}`,
      ),
    ),
  );

  /* voices */
  $('vlist').replaceChildren(
    ...D.tts.map((v) =>
      h(
        'div',
        { class: 'voice' },
        h('h3', {}, short(v.m)),
        h(
          'div',
          { class: 'meta' },
          `${v.m.split('/')[0]} · ${v.p50 == null ? 'n/a' : v.p50 + ' s'} · ${v.k == null ? 'price n/a' : v.k === 0 ? 'free for now' : '$' + v.k.toFixed(3) + ' per 1,000 characters'} · read back ${v.same}/${v.of}`,
        ),
        v.file ? h('audio', { controls: '', preload: 'none', src: v.file }) : null,
      ),
    ),
  );

  /* realtime */
  const lab = { ok: 'Kept', warn: 'Watch', fail: 'Failed' };
  document
    .querySelector('#rtt tbody')
    .replaceChildren(
      ...D.rt.map((r) =>
        h(
          'tr',
          { class: r.m === D.bestRt ? 'hi' : '' },
          td('', r.m),
          td('n', r.fa == null ? 'n/a' : r.fa.toFixed(2) + ' s'),
          td('', h('span', { class: 'tag ' + r.flag }, lab[r.flag]), ' ', r.note),
          td('n', usd(r.min)),
          td('n', usd(r.call)),
        ),
      ),
    );
}
