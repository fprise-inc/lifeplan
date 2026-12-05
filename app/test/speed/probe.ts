// 画面の速さの計測で、ページの中に入れる測り役（window.__speed）。画面の部品は直さず、出来事と描画の時刻だけを取る（0290）。
// - スライダーの1刻み: マウスを動かした時刻（pointermove の時刻）から、input の出来事の処理（先出しの計算と画面の作り直し）が終わり、
//   次の描画（requestAnimationFrame の後の最初のタスク＝レイアウトと描画の段取りが済んだ後）までを測る
// - 先出しの計算の時間は、画面が持つ記録（開発用のサーバーのときだけ置く window.__financia.timings）の最後の行から取る
// - 本体の正の計算の代わり: 開発用のサーバーでは、本体（quickjs-ng。別のスレッド）の代わりに、画面と同じスレッドで engine.run・runBatch が動く。
//   実機では画面を止めない計算なので、動いた区間を覚えておき、測った時間に重なった分を分けて返す（呼ぶ側が引く）
// 時刻はどれも performance.now()（CPU を遅くしても時計は遅くならないので、遅くした分だけ長く出る）

/**
 * 画面の読み込みより前に入れる式: まとめた JS が置く FinanciaEngine を受け取り、本体の正の計算の代わりに使われる run・runBatch の
 * 動いた区間だけを覚える包みに替える（計算の中身・戻り値は変えない。セッション〔画面側の先出し〕は包まない）
 */
export const SPEED_PROBE_INIT = String.raw`
(() => {
  const runs = [];
  window.__speedHostRuns = runs;
  let wrapped;
  const timed = (real, name) => function (...args) {
    const run = { start: performance.now(), end: null };
    runs.push(run);
    try { return real[name](...args); } finally { run.end = performance.now(); }
  };
  Object.defineProperty(window, "FinanciaEngine", {
    configurable: true,
    enumerable: true,
    get: () => wrapped,
    set: (real) => {
      if (!real || typeof real.runBatch !== "function") { wrapped = real; return; }
      const fns = { run: timed(real, "run"), runBatch: timed(real, "runBatch") };
      wrapped = new Proxy(real, { get: (t, k) => (Object.hasOwn(fns, k) ? fns[k] : t[k]) });
    },
  });
})();
`;

/** 画面が出た後に入れる式（スライダーを探す・1刻みを待つ・指を離した後を待つ・「保存」を押した後を待つ） */
export const SPEED_PROBE = String.raw`
(() => {
  if (window.__speed) return;
  const now = () => performance.now();
  const isRange = (t) => t instanceof HTMLInputElement && t.type === "range";
  const timings = () => (window.__financia && window.__financia.timings) || [];
  const hostRuns = window.__speedHostRuns || [];
  /** from〜to に重なった、本体の正の計算の代わりの時間（ミリ秒。動いている途中の区間は to まで） */
  const hostWithin = (from, to) => hostRuns.reduce((s, r) => s + Math.max(0, Math.min(r.end ?? to, to) - Math.max(r.start, from)), 0);
  /** 次の描画の後（レイアウトと描画の段取りが済んだ後の最初のタスク）に呼ぶ */
  function afterPaint(fn) {
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => fn(now());
      ch.port2.postMessage(0);
    });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const countOthers = () => timings().filter((t) => t.kind !== "preview").length;

  let moveTs = null;
  let upTs = null;
  /** 待っている出来事（arm で作る。kind は "input"＝スライダーの1刻み、"click"＝ボタン。出来事が来て描画まで済んだら resolve） */
  let armed = null;
  let cur = null;
  document.addEventListener("pointermove", (e) => { moveTs = e.timeStamp; }, true);
  // 指を離した・ボタンを押した時刻（settle がここから数える）
  document.addEventListener("pointerup", (e) => { upTs = e.timeStamp; }, true);
  const wants = (e) => armed !== null && e.type === armed.kind && (armed.kind === "input" ? isRange(e.target) : !!(e.target instanceof Element && e.target.closest("button")));
  // 先に呼ばれる側（画面の処理の前）: 始まりの時刻
  const begin = (e) => {
    if (!wants(e) || armed.started) return;
    armed.started = true;
    // スライダーはマウスを動かした時刻、ボタンは押した（離した）時刻から数える
    const t0 = armed.kind === "input" ? (moveTs ?? e.timeStamp) : e.timeStamp;
    if (armed.kind === "click") upTs = e.timeStamp;
    cur = { t0, start: now(), last: timings().at(-1), el: e.target, text: armed.kind === "input" ? e.target.getAttribute("aria-valuetext") : null };
  };
  // 後に呼ばれる側: 画面の処理（先出しの計算）と、それに続く画面の作り直し（マイクロタスク）の後
  const finish = (e) => {
    if (cur === null || armed === null || e.type !== armed.kind) return;
    const c = cur;
    const a = armed;
    cur = null;
    const end = now();
    const all = timings();
    const added = all.slice(all.indexOf(c.last) + 1).filter((x) => x.kind === "preview");
    const calc = added.length > 0 ? added.reduce((s, x) => s + x.ms, 0) : null;
    afterPaint((painted) => {
      a.resolve({
        value: a.kind === "input" ? Number(c.el.value) : 0,
        valueText: a.kind === "input" ? c.el.getAttribute("aria-valuetext") : null,
        inputDelay: c.start - c.t0,
        handler: end - c.start,
        calc,
        paint: painted - end,
        total: painted - c.t0,
        hostDelay: hostWithin(c.t0, c.start),
        hostPaint: hostWithin(end, painted),
        changed: a.kind === "input" ? c.el.getAttribute("aria-valuetext") !== c.text : true,
        idle: countOthers() !== a.others,
      });
    });
  };
  for (const type of ["input", "click"]) {
    document.addEventListener(type, begin, true);
    document.addEventListener(type, finish, false);
  }

  window.__speed = {
    ready: () => !!window.__financia && Array.isArray(window.__speedHostRuns),
    /** 画面と同じスレッドで決まった計算をして、かかった時間を返す（CPU を遅くした倍率が効いているかを見る） */
    spin(n) {
      const t = now();
      let x = 0;
      for (let i = 0; i < n; i++) x = (x + Math.sqrt(i) * 1.000001) % 1000003;
      return { ms: now() - t, x };
    },
    /** スライダーの今の様子（つまみの位置を決めるため）。key は data-lever か data-item。見える所へ動かしてから読む */
    slider(key) {
      const el = [...document.querySelectorAll("input[type=range]")].find((x) => x.dataset.lever === key || x.dataset.item === key);
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      const lab = el.getAttribute("aria-label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.textContent) || key;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { key, label: lab.trim(), min: Number(el.min), max: Number(el.max), step: Number(el.step) || 1, value: Number(el.value), disabled: el.disabled || !!el.closest("fieldset[disabled]"), covered: hit !== el, x: r.left, y: r.top, width: r.width, height: r.height };
    },
    sliders() {
      return [...document.querySelectorAll("main input[type=range]")].filter((el) => el.getBoundingClientRect().width > 0).map((el) => el.dataset.lever || el.dataset.item || "").filter((k) => k !== "");
    },
    /** 次の出来事（"input"＝スライダーの1刻み、"click"＝ボタン）を待つ用意 */
    arm(kind) {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      armed = { kind, started: false, resolve, promise, others: countOthers() };
    },
    /** arm の後の出来事の記録を待つ。出来事が ms の間に始まらなければ null（つまみが動かなかった） */
    async wait(ms) {
      const a = armed;
      if (a === null) return null;
      const t = now();
      while (!a.started && now() - t < ms) await sleep(10);
      const out = a.started ? await a.promise : null;
      armed = null;
      return out;
    },
    /**
     * 指を離した後・ボタンを押した後: 計算（ほかの枠の先出しの計算し直し・正の計算。開発用のサーバーでは代わりの計算）が済んで、
     * 記録が quiet ミリ秒のあいだ増えなくなるまで待つ（上限 ms）。離してから最後に記録が増えるまでの時間と、mark の後の
     * release・正の計算・本体の正の計算の代わりの時間を返す
     */
    async settle(quiet, ms) {
      const t0 = upTs ?? now();
      const first = window.__speedMark;
      const runs0 = window.__speedMarkRuns ?? hostRuns.length;
      let lastChange = now();
      let seen = "";
      for (;;) {
        const key = timings().length + ":" + hostRuns.length + ":" + (timings().at(-1)?.ms ?? "");
        const busy = hostRuns.some((r) => r.end === null);
        if (key !== seen || busy) { seen = key; lastChange = now(); }
        if (now() - lastChange >= quiet || now() - t0 > ms) break;
        await sleep(20);
      }
      const all = timings();
      const added = all.slice(all.indexOf(first) + 1);
      const sum = (kind) => { const xs = added.filter((x) => x.kind === kind); return xs.length > 0 ? xs.reduce((s, x) => s + x.ms, 0) : null; };
      return { total: lastChange - t0, releaseMs: sum("release"), canonicalMs: sum("canonical"), host: hostRuns.slice(runs0).reduce((s, r) => s + ((r.end ?? now()) - r.start), 0), hostRuns: hostRuns.length - runs0, timedOut: now() - t0 > ms };
    },
    /** 本体へ頼んだ計算の数（開発用のサーバーでは、本体の正の計算の代わりが動いた回数。実機では本体〔別のスレッド〕へ頼む計算の数） */
    hostCalls: () => hostRuns.length,
    /** いまの記録の位置を覚える（離す・押す前に呼ぶ。settle は、ここから後の記録を集める） */
    mark() {
      window.__speedMark = timings().at(-1);
      window.__speedMarkRuns = hostRuns.length;
    },
  };
})();
`;
