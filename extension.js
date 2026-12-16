// SPDX-License-Identifier: GPL-2.0-or-later
// Quanto: live exchange rates in your GNOME panel.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Fmt from './format.js';
import * as Pairs from './pairs.js';

const API = 'https://economia.awesomeapi.com.br/json';

const RETRY_DELAYS = [15, 30, 60, 120];  // seconds to wait after each consecutive failure
const MARKET_CHECK = 1800;               // while the market is closed, look again every 30 min
const HISTORY_TTL = 3600;                // the 30-day chart is fetched at most once per hour

const now = () => Math.floor(Date.now() / 1000);

// The FX market trades 24h from Sunday 17:00 to Friday 17:00, New York time.
function marketClosed() {
    let tz;
    try {
        tz = GLib.TimeZone.new_identifier('America/New_York');
    } catch {
        tz = null;
    }
    const d = tz ? GLib.DateTime.new_now(tz) : GLib.DateTime.new_now_utc().add_hours(-5);
    const day = d.get_day_of_week();  // 1 = Monday … 7 = Sunday
    const hour = d.get_hour();
    return (day === 5 && hour >= 17) || day === 6 || (day === 7 && hour < 17);
}

// St.BoxLayout got an `orientation` property in GNOME 48 and deprecated `vertical`.
function vbox(params = {}) {
    const box = new St.BoxLayout(params);
    if ('orientation' in box)
        box.orientation = Clutter.Orientation.VERTICAL;
    else
        box.vertical = true;
    return box;
}

// A menu row that displays content without looking disabled. `reactive: false` would give it the
// theme's :insensitive (greyed-out) style, so it stays reactive but does not hover or activate.
function staticItem() {
    return new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false});
}

const SECONDARY = 'font-size: 0.9em; opacity: 0.85;';  // contrast stays well above WCAG AA

export default class QuantoExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._session = new Soup.Session({timeout: 20});
        this._cancellable = new Gio.Cancellable();

        this._quote = null;         // last good API answer
        this._stale = false;
        this._failures = 0;
        this._fetching = false;
        this._timer = null;
        this._history = null;
        this._historyAt = 0;
        this._fetchingHistory = false;
        this._lastSummary = null;
        this._readPair();

        this._buildButton();

        this._settingsId = this._settings.connect('changed', (_s, key) => {
            if (key === 'interval' || key === 'pause-when-market-closed')
                this._schedule(1);
            if (key === 'muted-until')
                this._updateAlertsMenu();
            if (key === 'pair')
                this._changePair();
        });

        this._network = Gio.NetworkMonitor.get_default();
        this._networkId = this._network.connect('network-changed', (_m, available) => {
            // the network came back after a failure: don't wait for the next cycle
            if (available && (this._stale || !this._quote))
                this._schedule(2);
        });

        this._tick(true);  // always fetch once when enabled, even with the market closed
    }

    disable() {
        this._stopTimer();
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._networkId) {
            this._network.disconnect(this._networkId);
            this._networkId = null;
        }
        this._network = null;
        if (this._settingsId) {
            this._settings.disconnect(this._settingsId);
            this._settingsId = null;
        }
        this._settings = null;
        this._session?.abort();
        this._session = null;
        this._button?.destroy();
        this._button = null;
        this._label = null;
        this._warnIcon = null;
        this._items = null;
        this._entry = null;
        this._chart = null;
        this._history = null;
        this._quote = null;
    }

    _readPair() {
        const [base, quote] = this._settings.get_string('pair').split('-');
        const valid = c => /^[A-Z]{3}$/.test(c ?? '');
        const ok = valid(base) && valid(quote) && base !== quote;
        this._base = ok ? base : 'USD';
        this._quoteCcy = ok ? quote : 'BRL';
        this._route = Pairs.route(this._base, this._quoteCcy);
        this._alerted = {above: false, below: false, change: false};
    }

    _changePair() {
        this._readPair();
        this._quote = null;
        this._history = null;
        this._historyAt = 0;
        this._stale = false;
        this._failures = 0;
        this._chart.queue_repaint();
        this._items.chartRange.set_text(_('Loading…'));
        this._showQuote();
        this._tick(true);
    }

    // ------------------------------------------------------------------- UI

    _buildButton() {
        this._button = new PanelMenu.Button(0.0, this.metadata.name, false);
        const panelBox = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._label = new St.Label({text: '…', y_align: Clutter.ActorAlign.CENTER});
        this._warnIcon = new St.Icon({
            icon_name: 'dialog-warning-symbolic',
            style_class: 'system-status-icon',
            visible: false,
        });
        panelBox.add_child(this._label);
        panelBox.add_child(this._warnIcon);
        this._button.add_child(panelBox);

        const menu = this._button.menu;
        this._items = {};

        // headline rate; clicking copies the value
        const headline = new PopupMenu.PopupBaseMenuItem();
        this._items.headline = new St.Label({
            text: '…',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-weight: bold; font-size: 1.2em;',
        });
        headline.add_child(this._items.headline);
        headline.add_child(new St.Icon({icon_name: 'edit-copy-symbolic', style_class: 'popup-menu-icon'}));
        headline.accessible_name = _('Copy rate');
        headline.connect('activate', () => this._copy());
        menu.addMenuItem(headline);

        const info = staticItem();
        const infoBox = vbox({x_expand: true, style: 'spacing: 4px;'});
        this._items.bidAsk = new St.Label({text: ''});
        this._items.day = new St.Label({text: ''});
        this._items.status = new St.Label({text: _('Fetching…'), style: SECONDARY});
        infoBox.add_child(this._items.bidAsk);
        infoBox.add_child(this._items.day);
        infoBox.add_child(this._items.status);
        info.add_child(infoBox);
        menu.addMenuItem(info);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // 30-day chart
        const chartItem = staticItem();
        const chartBox = vbox({x_expand: true, style: 'spacing: 6px;'});
        chartBox.add_child(this._heading(_('Last 30 days')));
        this._chart = new St.DrawingArea({width: 260, height: 60, x_expand: true});
        this._chart.connect('repaint', area => this._drawChart(area));
        this._items.chartRange = new St.Label({text: _('Loading…'), style: SECONDARY});
        chartBox.add_child(this._chart);
        chartBox.add_child(this._items.chartRange);
        chartItem.add_child(chartBox);
        menu.addMenuItem(chartItem);

        // converter
        const convItem = staticItem();
        const convBox = vbox({x_expand: true, style: 'spacing: 6px;'});
        convBox.add_child(this._heading(_('Converter')));
        this._entry = new St.Entry({
            hint_text: _('Type an amount (e.g. 100)'),
            can_focus: true,
            x_expand: true,
        });
        this._items.conversion = new St.Label({text: '', visible: false});
        this._entry.clutter_text.connect('text-changed', () => this._convert());
        convBox.add_child(this._entry);
        convBox.add_child(this._items.conversion);
        convItem.add_child(convBox);
        menu.addMenuItem(convItem);

        // alerts and actions
        this._items.alerts = new PopupMenu.PopupSubMenuMenuItem('', true);
        this._items.alerts.icon.icon_name = 'preferences-system-notifications-symbolic';
        this._items.alerts.menu.addAction(_('Mute for 1 hour'), () => this._mute(3600));
        this._items.alerts.menu.addAction(_('Mute until tomorrow'), () => {
            const tomorrow = GLib.DateTime.new_now_local().add_days(1);
            const midnight = GLib.DateTime.new_local(
                tomorrow.get_year(), tomorrow.get_month(), tomorrow.get_day_of_month(), 0, 0, 0);
            this._mute(midnight.to_unix() - now());
        });
        this._items.unmute = this._items.alerts.menu.addAction(_('Unmute alerts'), () => this._mute(0));
        menu.addMenuItem(this._items.alerts);

        menu.addAction(_('Refresh now'), () => this._tick(true), 'view-refresh-symbolic');
        menu.addAction(_('Preferences'), () => this.openPreferences(), 'preferences-system-symbolic');

        menu.connect('open-state-changed', (_m, open) => {
            if (!open)
                return;
            this._updateAlertsMenu();
            if (now() - this._historyAt > HISTORY_TTL)
                this._fetchHistory();
        });

        Main.panel.addToStatusArea(this.uuid, this._button);
        this._updateAlertsMenu();
    }

    _heading(text) {
        return new St.Label({text, style: 'font-weight: bold;'});
    }

    _showQuote() {
        const q = this._quote;
        this._warnIcon.visible = this._stale;
        const symbol = Fmt.currencySymbol(this._base);
        if (!q) {
            this._label.set_text(`${symbol} …`);
            this._items.headline.set_text('…');
            this._items.bidAsk.set_text('');
            this._items.day.set_text('');
            this._convert();
            return;
        }
        this._label.set_text(`${symbol} ${Fmt.number(q.bid, Fmt.rateDigits(q.bid))}`);

        const arrow = q.pct > 0 ? '▲' : q.pct < 0 ? '▼' : '•';
        const rate = v => Fmt.money(v, this._quoteCcy, Fmt.rateDigits(v));
        this._items.headline.set_text(`${Fmt.money(1, this._base)} = ${rate(q.bid)}`);
        /* Translators: %s are amounts of money: the buying and the selling rates. */
        this._items.bidAsk.set_text(_('Buy %s  ·  Sell %s').format(rate(q.bid), rate(q.ask)));
        const change = `${arrow} ${Fmt.percent(q.pct)}`;
        if (Number.isFinite(q.low) && Number.isFinite(q.high)) {
            /* Translators: daily change (e.g. "▲ +0.52%"), then the day's low and high rates. */
            this._items.day.set_text(_('Today: %s  ·  low %s  ·  high %s')
                .format(change, rate(q.low), rate(q.high)));
        } else {
            /* Translators: daily change, e.g. "▲ +0.52%". */
            this._items.day.set_text(_('Today: %s').format(change));
        }
        this._convert();
    }

    _showStatus() {
        if (!this._items)
            return;
        const parts = [];
        if (this._quote) {
            /* Translators: %s is a time of day, e.g. "14:05" or "2:05 PM". */
            parts.push(_('Updated at %s').format(Fmt.time(this._quote.fetchedAt)));
        }
        if (this._route.kind === 'cross') {
            /* Translators: the pair is not quoted directly; %s is the currency both are compared to, e.g. "USD". */
            parts.push(_('via %s').format('USD'));
        }
        if (this._stale) {
            /* Translators: %s is a short error message, e.g. "HTTP 500". */
            parts.push(_('offline (%s)').format(this._error ?? _('error')));
        } else if (this._paused) {
            parts.push(_('market closed, updates paused'));
        }
        this._items.status.set_text(parts.join('  ·  ') || _('Fetching…'));
    }

    _convert() {
        if (!this._items)
            return;
        const amount = Fmt.parseAmount(this._entry.get_text());
        if (!this._quote || amount === null) {
            this._items.conversion.set_text('');
            this._items.conversion.visible = false;
            return;
        }
        const r = this._quote.bid;
        this._items.conversion.set_text(
            `${Fmt.money(amount, this._base)} = ${Fmt.money(amount * r, this._quoteCcy)}\n` +
            `${Fmt.money(amount, this._quoteCcy)} = ${Fmt.money(amount / r, this._base)}`);
        this._items.conversion.visible = true;
    }

    _copy() {
        if (!this._quote)
            return;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD,
            Fmt.number(this._quote.bid, Fmt.rateDigits(this._quote.bid)));
    }

    _drawChart(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const data = this._history;
        if (data && data.length > 1) {
            const min = Math.min(...data);
            const max = Math.max(...data);
            const span = max - min || 1;
            const pad = 4;
            const x = i => pad + (i / (data.length - 1)) * (w - 2 * pad);
            const y = v => h - pad - ((v - min) / span) * (h - 2 * pad);

            const up = data[data.length - 1] >= data[0];
            const [r, g, b] = up ? [0.38, 0.80, 0.45] : [0.93, 0.36, 0.36];

            // filled area under the line
            cr.moveTo(x(0), h);
            data.forEach((v, i) => cr.lineTo(x(i), y(v)));
            cr.lineTo(x(data.length - 1), h);
            cr.closePath();
            cr.setSourceRGBA(r, g, b, 0.15);
            cr.fill();

            cr.setLineWidth(2);
            cr.setSourceRGBA(r, g, b, 1);
            data.forEach((v, i) => (i ? cr.lineTo(x(i), y(v)) : cr.moveTo(x(i), y(v))));
            cr.stroke();
        }
        cr.$dispose();
    }

    // ------------------------------------------------------------- fetching

    _stopTimer() {
        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = null;
        }
    }

    _schedule(seconds) {
        this._stopTimer();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._timer = null;
            this._tick(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _tick(force) {
        if (!this._settings)
            return;
        this._paused = !force && this._settings.get_boolean('pause-when-market-closed') && marketClosed();
        if (this._paused) {
            this._showStatus();
            this._schedule(MARKET_CHECK);
            return;
        }
        this._refresh();
    }

    _getJson(url, callback) {
        const msg = Soup.Message.new('GET', url);
        this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, this._cancellable, (session, res) => {
            let json = null, error = null;
            try {
                const bytes = session.send_and_read_finish(res);
                // the raw number: get_status() throws for codes missing from Soup.Status, such as 429
                const status = msg.status_code;
                if (status !== Soup.Status.OK)
                    throw new Error(status === 429 ? _('API rate limit') : `HTTP ${status}`);
                json = JSON.parse(new TextDecoder().decode(bytes.get_data() ?? new Uint8Array()));
            } catch (e) {
                if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;  // extension disabled mid-request
                error = e;
            }
            if (this._button)  // may have been disabled while waiting
                callback(json, error);
        });
    }

    // Fetches all urls in parallel; calls back once with the answers in order, or the first error.
    _getAllJson(urls, callback) {
        const results = new Array(urls.length);
        let pending = urls.length, failed = false;
        urls.forEach((url, i) => this._getJson(url, (json, error) => {
            if (failed)
                return;
            if (error) {
                failed = true;
                callback(null, error);
                return;
            }
            results[i] = json;
            if (--pending === 0)
                callback(results, null);
        }));
    }

    _refresh() {
        if (this._fetching)
            return;
        this._fetching = true;
        this._stopTimer();

        const pair = `${this._base}-${this._quoteCcy}`;
        const route = this._route;
        this._getJson(`${API}/last/${route.legs.join(',')}`, (json, error) => {
            this._fetching = false;
            if (pair !== `${this._base}-${this._quoteCcy}`) {
                this._tick(true);  // the pair changed while this request was in flight
                return;
            }
            try {
                if (error)
                    throw error;
                const legs = route.legs.map(leg => json?.[leg.replace('-', '')]);
                if (legs.some(d => !d))
                    throw new Error(_('invalid response'));
                const q = Pairs.combine(route, legs.map(Pairs.parseQuote));
                if (!Number.isFinite(q.bid) || q.bid <= 0)
                    throw new Error(_('invalid response'));
                this._quote = {...q, fetchedAt: now()};
                this._stale = false;
                this._error = null;
                this._failures = 0;
                this._checkAlerts();
                this._schedule(this._settings.get_int('interval'));
            } catch (e) {
                this._stale = true;
                this._error = e.message;
                console.warn(`[quanto] ${e}`);
                const wait = RETRY_DELAYS[this._failures] ?? this._settings.get_int('interval');
                this._failures++;
                this._schedule(wait);
            }
            this._showQuote();
            this._showStatus();
        });
    }

    _fetchHistory() {
        if (this._fetchingHistory)
            return;
        this._fetchingHistory = true;
        const pair = `${this._base}-${this._quoteCcy}`;
        const route = this._route;
        this._getAllJson(route.legs.map(leg => `${API}/daily/${leg}/30`), (series, error) => {
            this._fetchingHistory = false;
            if (pair !== `${this._base}-${this._quoteCcy}`) {
                this._fetchHistory();
                return;
            }
            if (error || !series.every(Array.isArray)) {
                this._items.chartRange.set_text(_('Could not load the history'));
                return;
            }
            this._history = Pairs.combineHistory(route, series);
            this._historyAt = now();
            if (this._history.length) {
                const min = Math.min(...this._history);
                const max = Math.max(...this._history);
                const rate = v => Fmt.money(v, this._quoteCcy, Fmt.rateDigits(v));
                /* Translators: the lowest and highest rates of the last 30 days. */
                this._items.chartRange.set_text(_('low %s  ·  high %s').format(rate(min), rate(max)));
            }
            this._chart.queue_repaint();
        });
    }

    // --------------------------------------------------------------- alerts

    _muted() {
        return this._settings.get_int64('muted-until') > now();
    }

    _mute(seconds) {
        this._settings.set_int64('muted-until', seconds > 0 ? now() + seconds : 0);
    }

    _updateAlertsMenu() {
        if (!this._items)
            return;
        if (this._muted()) {
            const until = Fmt.dateTime(this._settings.get_int64('muted-until'));
            /* Translators: %s is a date and time, e.g. "12/17, 00:00". */
            this._items.alerts.label.set_text(_('Alerts: muted until %s').format(until));
            this._items.unmute.visible = true;
        } else {
            this._items.alerts.label.set_text(_('Alerts: on'));
            this._items.unmute.visible = false;
        }
    }

    // Each alert fires once and only fires again after its condition stops holding.
    // While muted, the alert is not marked as sent: if it still holds when the mute ends, it arrives.
    _alert(kind, condition, title, body) {
        if (!condition) {
            this._alerted[kind] = false;
            return;
        }
        if (this._alerted[kind] || this._muted())
            return;
        Main.notify(title, body);
        this._alerted[kind] = true;
    }

    _checkAlerts() {
        const {bid, pct: change} = this._quote;
        const above = this._settings.get_double('alert-above');
        const below = this._settings.get_double('alert-below');
        const changeLimit = this._settings.get_double('alert-change');
        const pair = `${this._base}/${this._quoteCcy}`;
        const rate = v => Fmt.money(v, this._quoteCcy, Fmt.rateDigits(v));

        /* Translators: %s is a currency pair, e.g. "USD/BRL". */
        this._alert('above', above > 0 && bid >= above, _('%s went up').format(pair),
            /* Translators: the current rate, then the limit the user set. */
            _('%s (limit %s)').format(rate(bid), rate(above)));
        this._alert('below', below > 0 && bid <= below, _('%s went down').format(pair),
            _('%s (limit %s)').format(rate(bid), rate(below)));
        this._alert('change', changeLimit > 0 && Math.abs(change) >= changeLimit,
            (change > 0 ? _('%s is surging today') : _('%s is plunging today')).format(pair),
            /* Translators: the daily change (e.g. "+2.10%"), then the current rate. */
            _('%s today, now %s').format(Fmt.percent(change), rate(bid)));

        if (this._settings.get_boolean('hourly-summary') && !this._muted()) {
            const hour = GLib.DateTime.new_now_local().format('%Y%m%d%H');
            if (this._lastSummary !== null && this._lastSummary !== hour) {
                const arrow = change > 0 ? '▲' : change < 0 ? '▼' : '•';
                Main.notify(pair, _('%s today, now %s').format(`${arrow} ${Fmt.percent(change)}`, rate(bid)));
            }
            this._lastSummary = hour;  // the first fetch only records the hour, no notification on enable
        }
    }
}
