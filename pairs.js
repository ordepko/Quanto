// SPDX-License-Identifier: GPL-2.0-or-later
// Which currencies can be picked, and how to get a rate for any pair of them.
//
// AwesomeAPI does not quote every pair (e.g. there is no GBP-CAD nor CAD-GBP). For a pair BASE-QUOTE:
//   1. BASE-QUOTE is quoted: use it as is.
//   2. Only QUOTE-BASE is quoted: invert it. Exact, including the day's low and high.
//   3. Neither: cross both currencies through USD (BASE-USD ÷ QUOTE-USD). The day's low and high
//      cannot be derived this way, so they are left out (NaN).

export const CURRENCIES = ['BRL', 'USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'CNY', 'ARS'];

const CROSS = 'USD';

// Pairs AwesomeAPI quotes, from https://economia.awesomeapi.com.br/json/available (base → quotes).
const QUOTED = {
    BRL: ['USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'CNY', 'ARS'],
    USD: ['BRL', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'CNY', 'ARS'],
    EUR: ['BRL', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'CNY', 'ARS'],
    GBP: ['BRL', 'USD', 'EUR', 'CHF', 'AUD', 'JPY'],
    CHF: ['BRL', 'USD', 'EUR', 'JPY'],
    CAD: ['BRL', 'USD', 'EUR', 'JPY'],
    AUD: ['BRL', 'USD', 'EUR', 'CHF', 'JPY'],
    JPY: ['BRL', 'USD', 'EUR'],
    CNY: ['BRL', 'USD', 'EUR', 'JPY'],
    ARS: ['BRL', 'USD', 'EUR'],
};

const quoted = (base, quote) => QUOTED[base]?.includes(quote) ?? false;

// How to get BASE-QUOTE: `legs` are the pairs to request from the API, in order.
// Codes outside the table (hand-edited settings) are tried as a direct pair.
export function route(base, quote) {
    if (quoted(base, quote) || !QUOTED[base] || !QUOTED[quote])
        return {kind: 'direct', legs: [`${base}-${quote}`]};
    if (quoted(quote, base))
        return {kind: 'inverse', legs: [`${quote}-${base}`]};
    return {kind: 'cross', legs: [`${base}-${CROSS}`, `${quote}-${CROSS}`]};
}

// One API entry (from /last or /daily) as numbers.
export function parseQuote(d) {
    return {
        bid: parseFloat(d?.bid),
        ask: parseFloat(d?.ask),
        high: parseFloat(d?.high),
        low: parseFloat(d?.low),
        pct: parseFloat(d?.pctChange),
    };
}

// Turns the quotes of a route's legs (in order) into the quote of the pair the user picked.
export function combine(r, quotes) {
    const [a, b] = quotes;
    if (r.kind === 'inverse') {
        return {
            bid: 1 / a.ask,
            ask: 1 / a.bid,
            high: 1 / a.low,
            low: 1 / a.high,
            pct: (100 / (100 + a.pct) - 1) * 100,
        };
    }
    if (r.kind === 'cross') {
        return {
            bid: a.bid / b.ask,
            ask: a.ask / b.bid,
            high: NaN,
            low: NaN,
            pct: ((100 + a.pct) / (100 + b.pct) - 1) * 100,
        };
    }
    return a;
}

const day = d => new Date(Number(d.timestamp) * 1000).toISOString().slice(0, 10);

// Daily series of each leg (as returned by /daily: newest first) → bids of the pair, oldest first.
// Cross pairs only keep the days both legs have.
export function combineHistory(r, series) {
    const [first, second] = series;
    let rows;
    if (r.kind === 'cross') {
        const byDay = new Map(second.map(d => [day(d), d]));
        rows = first.filter(d => byDay.has(day(d))).map(d => [d, byDay.get(day(d))]);
    } else {
        rows = first.map(d => [d]);
    }
    return rows
        .map(legs => combine(r, legs.map(parseQuote)).bid)
        .filter(v => Number.isFinite(v))
        .reverse();
}
