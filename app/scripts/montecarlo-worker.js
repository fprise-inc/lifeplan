/* global self, importScripts, setTimeout */
// 運用のばらつき（モンテカルロ。0287）の計算の側（Web Worker）。prepare-assets が public/engine/montecarlo-worker.js に写す。
// 同じ所の計算エンジン（engine.js）を読み込み、渡された範囲の通りを2通りずつ計算して、終わった通りから画面へ返す（画面は止まらない）。
// 受け取る: {type: "start", job, request, packs, options}（request・packs・options は JSON の文字列。options は from・to を含む）
// 返す: {type: "paths", job, paths: [{i, fin, short}], done} か {type: "error", job, code}
importScripts("engine.js");

self.onmessage = (e) => {
  const m = e.data;
  if (m === null || typeof m !== "object" || m.type !== "start") return;
  const engine = self.FinanciaEngine;
  if (engine === undefined || typeof engine.createMonteCarlo !== "function") {
    self.postMessage({ type: "error", job: m.job, code: "E_MC_ENGINE" });
    return;
  }
  const runner = engine.createMonteCarlo(m.request, m.packs, m.options);
  const step = () => {
    let out;
    try {
      out = JSON.parse(runner.next(2));
    } catch {
      self.postMessage({ type: "error", job: m.job, code: "E_MC_RUN" });
      return;
    }
    if (out.error !== undefined) {
      self.postMessage({ type: "error", job: m.job, code: out.error.code });
      return;
    }
    self.postMessage({ type: "paths", job: m.job, years: out.years, paths: out.paths, done: out.done });
    if (!out.done) setTimeout(step, 0);
  };
  step();
};
