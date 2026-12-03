// AI 接続口から頼まれた Web のヒアリングの発行（0222）を、画面で受けて行う所と、世帯ファイルにまだ入っていない依頼（事務所データ）の状態。
// - 本体の状態（3秒ごとの読み直し）の hearingJobs が1件以上なら、仕事を受け取って発行し（aiHearing.ts の runIssueJob）、置き場所に書いてから答える。
//   置き場所に書けなかったら、サーバーから消してから「発行できなかった」と答える（鍵を失った依頼を残さない）
// - 開いた世帯の依頼が事務所データにあれば、世帯ファイルへ移す（保存できてから事務所データから外す）
// - 事務所データへの書き込みは1つずつ、いつも事務所データを読み直した最新の値にかけて書く（officeHearingQueue。読み込みの前に書いても
//   事務所データの依頼と記録を消さない。読めないときは書かない・発行しない。0280）
// - 発行の前に本体に受け取ったことを知らせる（hearingJobClaim。時間切れ・オフの後は発行しない。0280）
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AiHost, AiHearingJob, HearingWebHost, OfficeHost } from "../../engine/host.ts";
import type { WorkingHousehold } from "../input/household.ts";
import { assignTo, EMPTY_OFFICE_HEARING, issueAndPlace, markSeen, moveInto, officeHearingQueue, pendingFor, withoutHousehold, withPending, type OfficeHearing, type ServerHandle } from "./aiHearing.ts";
import { webLog, withWebEntry, type WebLogEntry } from "./web.ts";
import { rememberedContact } from "./WebBuilder.tsx";

export interface AiHearingDeps {
  ai: AiHost | null;
  office: OfficeHost | null;
  web: HearingWebHost | null;
  /** 本体の状態の発行の仕事の数（3秒ごとの読み直し） */
  jobs: number;
  /** 事務所の鍵が使えるか */
  ready: boolean;
  /** 開いている保存した世帯（見本・保存していない世帯は null） */
  opened: () => { id: string; wh: WorkingHousehold; readOnly: boolean } | null;
  openedId: string | null;
  edit: (wh: WorkingHousehold) => void;
  saveNow: () => Promise<boolean>;
  look: { name: string; color: string | null };
}

export interface AiHearingState {
  store: OfficeHearing;
  /** 事務所データを置き換える（取り消し・結びつけ・確かめた印） */
  update: (f: (s: OfficeHearing) => OfficeHearing) => Promise<void>;
  /** 帯の「確かめる」: 見た印を付ける */
  seen: () => Promise<void>;
  /** 世帯の決まっていない依頼を、その世帯に結びつける（開いていればすぐ世帯ファイルへ移す） */
  assign: (requestId: string, householdId: string, customerNo: string | null) => Promise<boolean>;
  /** 事務所データの依頼を置き換える（取り消したとき） */
  putEntry: (entry: WebLogEntry) => Promise<void>;
  /** 完全削除した世帯の依頼と記録の行を外す（本体も事務所データから外している。0273）。外した依頼のサーバーの上の名前と合言葉を返す */
  forget: (householdId: string, fileRequestIds: readonly string[]) => Promise<ServerHandle[]>;
}

export function useAiHearing(d: AiHearingDeps): AiHearingState {
  const [store, setStore] = useState<OfficeHearing>(EMPTY_OFFICE_HEARING);
  const ref = useRef<OfficeHearing>(EMPTY_OFFICE_HEARING);
  const deps = useRef(d);
  deps.current = d;
  const busy = useRef(new Set<string>());

  // 事務所データの読み書き（1つずつ。いつも読み直してから書く。0280）
  const q = useMemo(
    () =>
      officeHearingQueue(
        () => {
          const o = deps.current.office;
          const read = o?.hearingRequests;
          const write = o?.putHearingRequests;
          if (o === null || read === undefined || write === undefined) return null;
          return { read: () => read.call(o), write: (v) => write.call(o, v) };
        },
        (s) => {
          ref.current = s;
          setStore(s);
        },
      ),
    [],
  );
  const serial = q.serial;

  // 読み込み（事務所の鍵が使えるようになったとき）
  useEffect(() => {
    if (!d.ready || d.office?.hearingRequests === undefined) return;
    void q.load().catch(() => undefined);
  }, [d.ready, d.office, q]);

  /** 開いている世帯へ、その世帯の依頼を移す（保存できてから事務所データから外す） */
  const moveOpened = useCallback(
    () =>
      serial(async () => {
        const o = deps.current.opened();
        if (o === null || o.readOnly) return;
        const { take } = pendingFor(await q.latest(), o.id);
        if (take.length === 0) return;
        const ids = webLog(o.wh).map((e) => e.record.requestId);
        deps.current.edit(moveInto(o.wh, take, ids));
        if (!(await deps.current.saveNow())) return;
        const moved = new Set(take.map((r) => r.entry.record.requestId));
        const now = await q.latest();
        await q.put({ ...now, requests: now.requests.filter((r) => !moved.has(r.entry.record.requestId)) });
      }),
    [serial, q],
  );
  useEffect(() => {
    if (d.openedId !== null && store.requests.some((r) => r.householdId === d.openedId)) void moveOpened().catch(() => undefined);
  }, [d.openedId, store, moveOpened]);

  // 発行の仕事: 本体の状態に仕事があると分かっている間は、1秒ごとに受け取りに行く（同じ数のまま次の仕事が来ても止まらないように）
  const pending = d.jobs > 0;
  useEffect(() => {
    if (!pending) return;
    const tick = async () => {
      const { ai, web } = deps.current;
      if (ai?.hearingJobs === undefined || ai.hearingJobDone === undefined) return;
      let list: AiHearingJob[];
      try {
        list = await ai.hearingJobs();
      } catch {
        return;
      }
      for (const job of list) {
        if (busy.current.has(job.jobId)) continue;
        busy.current.add(job.jobId);
        void serial(() => issueOne(job, web))
          .catch(() => ({ ok: false, code: "E_HOST", message: "発行できませんでした。URL は発行していません。" }))
          .then((answer) => ai.hearingJobDone?.(job.jobId, answer as unknown as Record<string, unknown>))
          .catch(() => undefined)
          .finally(() => busy.current.delete(job.jobId));
      }
    };
    /** 1件の発行（置き場所に書けたら答える。書けなければサーバーから消して断る） */
    const issueOne = async (job: AiHearingJob, web: HearingWebHost | null): Promise<unknown> => {
      if (web === null) return { ok: false, code: "E_HOST_NO_HEARING_WEB", message: "このアプリでは Web のヒアリングを使えません。URL は発行していません。" };
      const cur = deps.current;
      const ai = cur.ai;
      const claimJob = ai?.hearingJobClaim;
      const claim = ai === null || claimJob === undefined ? undefined : () => claimJob.call(ai, job.jobId);
      return issueAndPlace(
        job,
        { transport: web.call, config: () => web.config(), office: cur.look, privacyContact: rememberedContact(), opened: cur.opened(), now: new Date(), ...(claim !== undefined ? { claim } : {}) },
        q,
        async (entry) => {
          const o = cur.opened();
          if (o === null || o.id !== job.householdId) return false;
          cur.edit(withWebEntry(o.wh, entry));
          return cur.saveNow();
        },
      );
    };
    void tick();
    const t = setInterval(() => void tick(), 1000);
    return () => clearInterval(t);
  }, [pending, serial, q]);

  const update = useCallback(async (f: (s: OfficeHearing) => OfficeHearing) => void (await q.change(f)), [q]);
  const seen = useCallback(() => update(markSeen), [update]);
  const putEntry = useCallback((entry: WebLogEntry) => update((s) => withPending(s, entry)), [update]);
  const assign = useCallback(
    async (requestId: string, householdId: string, customerNo: string | null) => {
      await update((s) => assignTo(s, requestId, householdId, customerNo));
      await moveOpened();
      return !ref.current.requests.some((r) => r.entry.record.requestId === requestId);
    },
    [update, moveOpened],
  );
  // 本体が事務所データから外した後の値を読み直してから合わせる（画面が覚えている古い値で書き戻して、外した依頼を戻さないように）。
  // サーバーから消す依頼は、本体が外す前に画面が覚えていた値から選ぶ
  const forget = useCallback(
    (householdId: string, fileRequestIds: readonly string[]) =>
      serial(async () => {
        const { servers } = withoutHousehold(ref.current, householdId, fileRequestIds);
        if (deps.current.office?.hearingRequests === undefined) return servers;
        const latest = await q.latest();
        const { rest } = withoutHousehold(latest, householdId, fileRequestIds);
        if (rest.requests.length !== latest.requests.length || rest.log.length !== latest.log.length) await q.put(rest);
        return servers;
      }),
    [serial, q],
  );
  return { store, update, seen, assign, putEntry, forget };
}
