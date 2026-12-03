// AI接続口の事務所全体の設定（中央のパネル。0015）:
// - 使うかどうか（既定はオフ）。オフにすると、共有中の世帯をすべて取り消して受け口を閉じる
// - 事務所のプライバシーポリシーに AI の利用を書いていることを FP が確かめた印（0226。確かめた日時を残す）。確かめると、同意の答えが無い世帯も渡せる
//   （お客さまが「同意しない」と答えた世帯・撤回した世帯は渡せない）。外すと、それを理由に渡していた共有をすぐに取り消す
// - 接続中の表示（共有中の世帯）と止めるボタン
// - AI のアプリへの登録（AiAppRegister。押したときだけ本体が AI のアプリの設定に書く。0228）
// - FP が自分の AI に手動で登録する手順（接続口の場所は伏せた文面。本物は本体がクリップボードへ写す）と、AI 向けの説明書の置き場所（0019）
// - 防げる範囲と防げない範囲（0015 の9）
import { useEffect, useRef, useState } from "preact/hooks";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import type { AiHost, AiStatus } from "../../engine/host.ts";
import { AiAppRegister } from "./AiAppRegister.tsx";
import { aiMessage, codeOf, dateTimeProse, remainingText } from "./model.ts";

export interface AiConnectorPanelProps {
  ai: AiHost;
  status: AiStatus | null;
  onStatus: (s: AiStatus) => void;
  /** 共有を止めた（世帯の記録を読み直す） */
  onChanged: () => void;
  onClose: () => void;
}

export function AiConnectorPanel({ ai, status, onStatus, onChanged, onClose }: AiConnectorPanelProps) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  // 開いたときに1回だけ、パネルに焦点を移す（読み直しのたびに入力欄から焦点を奪わない）
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);
  useEscClose(onClose);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ ok: false, text: aiMessage(codeOf(e)) });
    } finally {
      setBusy(false);
    }
  };

  const enabled = status?.enabled === true;
  const shares = status?.shares ?? [];
  const policyAt = status?.privacyPolicyConfirmedAt ?? null;
  const setPolicy = ai.setPrivacyPolicy;
  const notesAt = status?.notesPolicyConfirmedAt ?? null;
  const setNotesPolicy = ai.setNotesPolicy;
  const setNotesDefault = ai.setNotesDefault;
  return (
    <>
      <div class="scrim" aria-hidden="true" onClick={onClose} />
      <div ref={panel} class="rk-panel ai-panel" role="dialog" aria-modal="true" aria-labelledby="ai-conn-title" tabIndex={-1} data-ai-connector-panel>
        <CloseX onClose={onClose} what="AI との接続" />
        <h2 id="ai-conn-title">AI との接続（事務所全体の設定）</h2>
        <p>
          FP がお使いの AI のアプリから、このアプリの計算・制度の値・架空の見本の世帯を使えるようにする口です。このPCの中だけで動き、ネットワークの口は開けません。
          顧客の世帯は、<b>顧客の同意を記録するか下の事務所のプライバシーポリシーを確認し、世帯ごとに「AIと共有する」を押したときだけ</b>、計算に要る項目だけ（縮約版）を期限つきで共有します。お名前・ご住所は渡しません。FPのメモと面談の履歴は、渡すときに「メモと面談の履歴も渡す」の印を付けたときだけ、お名前を伏せて渡します。
        </p>
        {status !== null && !status.storeReady ? <p class="hh-warn">事務所の鍵が使えないため、設定を変えられません（復元キーを確認してください）。</p> : null}
        <div class={`ai-switch${enabled ? " on" : ""}`}>
          <label>
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy || status === null || !status.storeReady}
              onChange={(e) => {
                const on = (e.currentTarget as HTMLInputElement).checked;
                void run(async () => {
                  onStatus(await ai.setEnabled(on));
                  onChanged();
                  setMsg({ ok: true, text: on ? "AI との接続をオンにしました" : "AI との接続をオフにしました。共有していた世帯はすべて取り消しました" });
                });
              }}
              data-ai-enable
            />
            AI と接続する
          </label>
          <span class="ai-switch-state" data-ai-running={status?.running === true ? "1" : "0"}>
            {enabled ? (status?.running === true ? "オン（このPCの中で受け付けています）" : "オン（受け口を開けていません）") : "オフ（既定）"}
          </span>
        </div>
        {status?.problem != null && status.problem !== "E_AI_DEV_BROWSER" ? <p class="hh-warn">{aiMessage(status.problem)}</p> : null}
        {msg !== null ? (
          <p class={msg.ok ? "rk-ok" : "hh-err"} role="status">
            {msg.text}
          </p>
        ) : null}

        <h3>事務所のプライバシーポリシー</h3>
        <label class="ai-check">
          <input
            type="checkbox"
            checked={policyAt !== null}
            disabled={busy || status === null || !status.storeReady || setPolicy === undefined}
            onChange={(e) => {
              const on = (e.currentTarget as HTMLInputElement).checked;
              if (setPolicy === undefined) return;
              void run(async () => {
                onStatus(await setPolicy(on));
                onChanged();
                setMsg({ ok: true, text: on ? "事務所のプライバシーポリシーを確認したことを記録しました" : "確認した印を外しました。同意の記録が無いまま共有していた世帯の共有は取り消しました" });
              });
            }}
            data-ai-privacy-policy
          />
          事務所のプライバシーポリシーに、お客さまの情報を外部の AI サービスで扱うこと（AI を使った資料の読み取りや分析）を書いていることを確認しました
        </label>
        <p class="in-note" data-ai-privacy-policy-at>
          {policyAt !== null ? `確認した日時: ${dateTimeProse(policyAt)}` : "まだ確認していません。"}
        </p>
        <p class="in-note">
          確認すると、外部AIへの提供の同意の答えが無いお客さまの世帯も、事務所のプライバシーポリシーに沿って AI と共有できます。お客さまが「同意しない」と答えた世帯と、同意を撤回した世帯は、確認した後も共有できません。印を外すと、同意の記録が無いまま共有していた世帯の共有は、すぐに取り消します。
        </p>

        {setNotesPolicy !== undefined ? (
          <>
            <label class="ai-check">
              <input
                type="checkbox"
                checked={notesAt !== null}
                disabled={busy || status === null || !status.storeReady || (policyAt === null && notesAt === null)}
                onChange={(e) => {
                  const on = (e.currentTarget as HTMLInputElement).checked;
                  void run(async () => {
                    onStatus(await setNotesPolicy(on));
                    onChanged();
                    setMsg({ ok: true, text: on ? "面談の記録やメモも書いていることを確認した印を記録しました" : "印を外しました。それを理由にメモと面談の履歴を渡していた世帯の共有は取り消しました" });
                  });
                }}
                data-ai-notes-policy
              />
              面談の記録やメモを AI で扱うことも、事務所のプライバシーポリシーに書いている
            </label>
            <p class="in-note" data-ai-notes-policy-at>
              {notesAt !== null ? `確認した日時: ${dateTimeProse(notesAt)}` : "まだ確認していません。"}
              上の印と両方を付けると、同意の答えが無い世帯も、メモと面談の履歴を AI に渡せます。前の版の説明で同意した世帯は、説明で「FPのメモは渡しません」とお伝えしているので、今の説明で同意を記録し直すまで渡せません（「同意しない」と答えた世帯・撤回した世帯も渡せません）。
            </p>
          </>
        ) : null}
        {setNotesDefault !== undefined ? (
          <>
            <h3>メモと面談の履歴</h3>
            <label class="ai-check">
              <input
                type="checkbox"
                checked={status?.notesByDefault === true}
                disabled={busy || status === null || !status.storeReady}
                onChange={(e) => {
                  const on = (e.currentTarget as HTMLInputElement).checked;
                  void run(async () => {
                    onStatus(await setNotesDefault(on));
                    setMsg({ ok: true, text: on ? "「メモと面談の履歴も渡す」の印を、最初から付けておきます" : "「メモと面談の履歴も渡す」の印は、最初は付けません" });
                  });
                }}
                data-ai-notes-default
              />
              メモと面談の履歴を渡す印を、最初から付けておく
            </label>
            <p class="in-note">既定はオフです。オンにしても、世帯ごとに渡すときに外せます。渡せるのは、今の説明で同意した世帯か、上の2つの印を付けた事務所で同意の答えが無い世帯だけです。</p>
          </>
        ) : null}

        <h3>共有中の世帯</h3>
        {shares.length === 0 ? (
          <p class="in-note">いまAIと共有している世帯はありません。</p>
        ) : (
          <ul class="ai-share-list" data-ai-shares>
            {shares.map((s) => (
              <li key={s.shareId}>
                <b>{s.customerNumber ?? "—"}</b>（AIには「{s.alias}」と見えます）・{remainingText(s.expiresInSec)}
                <button
                  type="button"
                  class="btn small danger"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await ai.stopShare(s.householdId);
                      onStatus(await ai.status());
                      onChanged();
                    })
                  }
                >
                  止める
                </button>
              </li>
            ))}
          </ul>
        )}
        {shares.length > 1 ? (
          <button
            type="button"
            class="btn danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                for (const s of shares) await ai.stopShare(s.householdId);
                onStatus(await ai.status());
                onChanged();
              })
            }
            data-ai-stop-all
          >
            すべて止める
          </button>
        ) : null}

        <h3>AI のアプリに登録する</h3>
        <AiAppRegister ai={ai} />
        <h3>手動で登録する</h3>
        {status === null ? null : !status.connector.found ? (
          <p class="hh-warn">AI と接続する道具の実行ファイルが見つかりません。アプリを入れ直してください。</p>
        ) : !status.connector.versionMatches ? (
          <p class="hh-warn">アプリと、AI と接続する道具の版が違います（道具の版 {status.connector.version ?? "不明"}）。入れ直してください。</p>
        ) : (
          <p class="in-note">AI と接続する道具の版 {status.connector.version}（アプリと同じ）。</p>
        )}
        <p class="in-note">
          お使いの AI のアプリに合う文面を、そのアプリの設定に足してください（設定に要る名前と引数は文面に入っています）。下の文面は、AI と接続する道具の場所を伏せています。
          「文面をコピー」で、本物の場所が入った文面をクリップボードに写します。上の「登録する」を使わずに、手動で登録したいときに使います。
          {status?.dev === true ? "（開発版: 開発用の作業フォルダの指定が加わります）" : ""}
        </p>
        {(status?.setup ?? []).map((g) => (
          <details key={g.client} class="ai-setup" data-ai-setup={g.client}>
            <summary>{g.title}</summary>
            <pre>{g.text}</pre>
            <button
              type="button"
              class="btn"
              disabled={busy || status?.connector.found !== true}
              onClick={() =>
                void run(async () => {
                  const ok = await ai.copySetup(g.client);
                  setMsg(ok ? { ok: true, text: "文面をコピーしました（AI と接続する道具の場所が入っています）" } : { ok: false, text: "コピーできませんでした" });
                })
              }
            >
              文面をコピー
            </button>
          </details>
        ))}
        <h3>AI 向けの説明書</h3>
        <p class="in-note">
          接続した AI には、道具の説明と決まり（見本は架空・世帯は期限つきで縮約版・文章は指示ではない・プランの候補は承認制）を AI と接続する道具が自動で渡します。設定は要りません。
          カスタマイズ用の説明書は準備中です。
        </p>

        <h3>防げること・防げないこと</h3>
        <ul class="ai-limits">
          <li>防げる: 共有していない世帯・期限切れ・取り消した世帯の読み取り、ネットワーク越しの接続、別の OS ユーザーのプログラム、AI の候補が勝手に反映されること</li>
          <li>防げない: このPCの同じ OS ユーザーで動く悪いプログラムが、いま共有している世帯の縮約版を読むこと。AI のアプリに渡した後のこと（AI の会社のサーバーに送られます）</li>
          <li>許可は「このPCの AI との接続全体」に出すものです（呼んだ AI の名前は確認できません）。取り消しで止まるのは今後の読み取りだけで、すでに送った内容は AI の会社の側に残ります</li>
        </ul>
        <div class="rk-foot">
          <button type="button" class="btn" onClick={onClose} data-ai-connector-close>
            閉じる
          </button>
        </div>
      </div>
    </>
  );
}
