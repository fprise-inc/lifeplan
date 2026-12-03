// 合計所得金額が上限（扶養親族・同一生計配偶者の所得の要件など）以下か。要件を満たすかだけを読むための小さな部品（0006 の追記）
// 改訂2（0278）: 合計所得金額に分離課税の譲渡所得（tax.totalIncome の separate。土地建物等は特別控除の前）を足す。所得税の判定（incomeTax。
// 住宅ローン控除の所得の要件など）は分離課税の退職所得の金額も足す（所得税法2条1項30号・租税特別措置法の読み替え。住民税は現年分離課税の
// 退職所得を含めない）。前は総所得金額の分だけで、退職金・不動産を売った年に上限を超えても要件を満たした
import { defineComponent, type TotalIncomeOutput, type Yen } from "../../sdk/index.ts";

export default defineComponent<{ member: string; year: number; limit: Yen; incomeTax?: boolean }, { within: boolean }>({
  id: "tax.incomeWithin",
  title: "合計所得金額が上限以下か",
  contract: "1.0",
  revision: 2,
  requires: { "tax.totalIncome": ">=1 <2" },
  params: [],
  reads: [],
  input: "tax.incomeWithin.input",
  output: "tax.incomeWithin.output",
  compute(input, ctx) {
    const inc = ctx.call<TotalIncomeOutput>("tax.totalIncome", { member: input.member, year: input.year });
    const total = inc.total + (inc.separate ?? 0) + (input.incomeTax === true ? (inc.retirement ?? 0) : 0);
    return { within: total <= input.limit };
  },
});
