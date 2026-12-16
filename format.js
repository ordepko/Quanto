// SPDX-License-Identifier: GPL-2.0-or-later
// Number, money and date formatting that follows the system locale.
// GJS's Intl picks up the locale from the environment (LANG / LC_*), so no locale is passed here.

const cache = new Map();
function nf(key, options) {
    if (!cache.has(key))
        cache.set(key, new Intl.NumberFormat(undefined, options));
    return cache.get(key);
}

// Rates below 1 (e.g. JPY/BRL ≈ 0.035) need more decimals to be useful.
export function rateDigits(value) {
    return Math.abs(value) < 1 ? 4 : 2;
}

export function number(value, digits = 2) {
    return nf(`n${digits}`, {minimumFractionDigits: digits, maximumFractionDigits: digits}).format(value);
}

export function money(value, currency, digits = 2) {
    return nf(`m${currency}${digits}`, {
        style: 'currency',
        currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    }).format(value);
}

export function percent(value) {
    return nf('pct', {
        style: 'percent',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        signDisplay: 'always',
    }).format(value / 100);
}

export function currencySymbol(currency) {
    const part = nf(`s${currency}`, {style: 'currency', currency})
        .formatToParts(0).find(p => p.type === 'currency');
    return part?.value ?? currency;
}

export function currencyName(currency) {
    try {
        return new Intl.DisplayNames(undefined, {type: 'currency'}).of(currency) ?? currency;
    } catch {
        return currency;
    }
}

export function time(unixSeconds) {
    return new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'})
        .format(new Date(unixSeconds * 1000));
}

export function dateTime(unixSeconds) {
    return new Intl.DateTimeFormat(undefined, {
        month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(new Date(unixSeconds * 1000));
}

function separators() {
    const parts = nf('sep', {useGrouping: true}).formatToParts(12345.6);
    return {
        group: parts.find(p => p.type === 'group')?.value ?? ',',
        decimal: parts.find(p => p.type === 'decimal')?.value ?? '.',
    };
}

// Parses what people actually type, in any locale: "1234.5", "1.234,50", "1,234.50", "10,5", "10.5".
// - Both "." and "," present: the last one is the decimal separator.
// - Only one kind: it is a thousands separator if it repeats, or if it is the locale's group
//   separator followed by exactly three digits ("1.000" in pt-BR, "1,000" in en-US).
//   Otherwise it is the decimal separator ("10.5" works in pt-BR too).
// Returns null for anything that is not a number.
export function parseAmount(text) {
    let s = text.trim().replace(/[\s  ']/g, '');
    if (!s || !/^[0-9.,]+$/.test(s))
        return null;

    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    let decimal = null;
    if (lastDot >= 0 && lastComma >= 0) {
        decimal = lastDot > lastComma ? '.' : ',';
    } else if (lastDot >= 0 || lastComma >= 0) {
        const sep = lastDot >= 0 ? '.' : ',';
        const count = s.split(sep).length - 1;
        const after = s.length - s.lastIndexOf(sep) - 1;
        const isGroup = count > 1 || (sep === separators().group && after === 3);
        decimal = isGroup ? null : sep;
    }

    const group = decimal === '.' ? ',' : decimal === ',' ? '.' : null;
    if (group)
        s = s.split(group).join('');
    if (decimal)
        s = s.replace(decimal, '.');
    else
        s = s.replace(/[.,]/g, '');

    const value = Number(s);
    return Number.isFinite(value) ? value : null;
}
