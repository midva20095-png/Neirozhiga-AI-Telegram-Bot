// Shared by the lessons and the tool directory. Use the edition's decimalScale
// and decimalNumber for money. Round only when displaying or pricing in cents.
(function installCalculations() {
  const estimate = estimateMath;
  estimateMath = function (v) {
    if (!['rate', 'reserve', 'capacity', 'margin', 'hours', 'direct'].every(k => Number.isFinite(v[k]))) return null;
    const result = estimate(v);
    return result && Number.isFinite(result.weeks) ? result : null;
  };

  savingsMath = function (v) {
    if (savingsFields.some(([k]) => !Number.isFinite(v[k]) || v[k] < 0) ||
        v.principal > 1e9 || v.monthly > 1e8 || v.rate > 100 || v.inflation > 100 ||
        !Number.isInteger(v.months) || v.months < 1 || v.months > 120) return null;
    const { scale, ints: [initial, monthly] } = decimalScale([v.principal, v.monthly]);
    const contributed = decimalNumber(initial + monthly * BigInt(v.months), scale);
    // Interest accrues on the opening balance. The final instalment earns nothing.
    let interest = 0, simpleInterest = 0;
    for (let i = 0; i < v.months; i++) {
      const opening = v.principal + v.monthly * i;
      interest += (opening + interest) * v.rate / 1200;
      simpleInterest += opening * v.rate / 1200;
    }
    const balance = contributed + interest;
    return { balance, simple: contributed + simpleInterest, contributed, interest,
      real: balance / Math.pow(1 + v.inflation / 100, v.months / 12) };
  };

  debtMath = function (v) {
    const { scale: s, ints: [income, mortgage, consumer, cards, other, payment, living, rise, drop] } =
      decimalScale([v.income, v.mortgage, v.consumer, v.cards, v.other, v.newpay, v.living, v.rise, v.drop]);
    const percent = 100n * s;
    const amount = n => decimalNumber(n, s);
    const current = mortgage + consumer + cards + other;
    const total = current + payment, out = total + living, stressOut = out + rise;
    const reduced = income * (percent - drop);
    const stressIncome = decimalNumber(reduced, s * percent);
    const stress = decimalNumber(reduced - stressOut * percent, s * percent);
    const ratio = (n, d) => d > 0 && Number.isFinite(n / d) ? n / d : null;
    return {
      current: amount(current), total: amount(total), out: amount(out), stressOut: amount(stressOut),
      base: amount(income - current - living), after: amount(income - out), stressIncome, stress,
      pdn: ratio(100 * amount(current), v.income), next: ratio(100 * amount(total), v.income),
      stressPdn: ratio(100 * amount(total), stressIncome),
      cover: ratio(v.reserve, amount(out)), deficitCover: ratio(v.reserve, -stress)
    };
  };

  insuranceMath = function (damage, premium, limit, deductible, type, covered) {
    const { scale, ints: [d, p, l, f] } = decimalScale([damage, premium, limit, deductible]);
    const eligible = !covered || d <= f ? 0n : type === 'conditional' ? d : d - f;
    const payout = eligible < l ? eligible : l;
    return { payout: decimalNumber(payout, scale), own: decimalNumber(d - payout, scale),
      total: decimalNumber(p + d - payout, scale) };
  };
})();
