// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import * as Fmt from './format.js';
import * as Pairs from './pairs.js';

const fill = (template, ...args) => args.reduce((s, a) => s.replace('%s', a), template);

export default class QuantoPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: _('General'), icon_name: 'preferences-system-symbolic'});
        window.add(page);

        const spin = (key, title, subtitle, min, max, step, digits) => {
            const row = Adw.SpinRow.new_with_range(min, max, step);
            row.set({title, subtitle, digits});
            settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            return row;
        };
        const toggle = (key, title, subtitle) => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            return row;
        };

        // currency pair: any currency to any other
        const currency = new Adw.PreferencesGroup({title: _('Currency')});
        const readPair = () => settings.get_string('pair').split('-');
        const codes = [...Pairs.CURRENCIES];
        for (const c of readPair()) {
            if (/^[A-Z]{3}$/.test(c) && !codes.includes(c))
                codes.push(c);  // keep a hand-edited currency selectable
        }
        const labels = codes.map(c => `${Fmt.currencyName(c)} (${c})`);
        const currencyRow = (title, subtitle) => new Adw.ComboRow({
            title, subtitle, model: Gtk.StringList.new(labels),
        });
        const fromRow = currencyRow(_('From'), _('The currency being priced'));
        const toRow = currencyRow(_('To'), _('The currency the rate is shown in'));

        // Picking the currency already on the other side swaps the two.
        let syncing = false;
        const pick = (side, code) => {
            if (syncing || !code)
                return;
            const [base, quote] = readPair();
            let pair;
            if (side === 'from')
                pair = [code, code === quote ? base : quote];
            else
                pair = [code === base ? quote : base, code];
            if (pair.join('-') !== settings.get_string('pair'))
                settings.set_string('pair', pair.join('-'));
        };
        fromRow.connect('notify::selected', () => pick('from', codes[fromRow.selected]));
        toRow.connect('notify::selected', () => pick('to', codes[toRow.selected]));

        const swapButton = new Gtk.Button({
            icon_name: 'object-flip-vertical-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: _('Swap currencies'),
        });
        swapButton.add_css_class('flat');
        swapButton.connect('clicked', () => {
            const [base, quote] = readPair();
            settings.set_string('pair', `${quote}-${base}`);
        });
        const swapRow = new Adw.ActionRow({title: _('Swap currencies'), activatable_widget: swapButton});
        swapRow.add_suffix(swapButton);

        const syncPair = () => {
            const [base, quote] = readPair();
            syncing = true;
            fromRow.selected = Math.max(0, codes.indexOf(base));
            toRow.selected = Math.max(0, codes.indexOf(quote));
            syncing = false;
            currency.description = Pairs.route(base, quote).kind === 'cross'
                ? fill(_('%s is not quoted against %s directly: the rate is calculated through %s, and the day\'s low and high are not available.'),
                    base, quote, 'USD')
                : '';
        };
        syncPair();
        currency.add(fromRow);
        currency.add(toRow);
        currency.add(swapRow);
        page.add(currency);

        // alerts
        const quoteCcy = () => settings.get_string('pair').split('-')[1] ?? '';
        const alerts = new Adw.PreferencesGroup({
            title: _('Alerts'),
            description: _('Set to 0 to turn an alert off.'),
        });
        const above = spin('alert-above', _('Notify when the rate rises to'), quoteCcy(), 0, 100000, 0.05, 2);
        const below = spin('alert-below', _('Notify when the rate falls to'), quoteCcy(), 0, 100000, 0.05, 2);
        alerts.add(above);
        alerts.add(below);
        alerts.add(spin('alert-change', _('Notify when the daily change exceeds'), '%', 0, 20, 0.1, 1));
        alerts.add(toggle('hourly-summary', _('Hourly summary'), _('One notification per hour with the current rate')));
        page.add(alerts);

        const pairId = settings.connect('changed::pair', () => {
            syncPair();
            above.subtitle = quoteCcy();
            below.subtitle = quoteCcy();
        });
        window.connect('close-request', () => settings.disconnect(pairId));

        // updates
        const updates = new Adw.PreferencesGroup({title: _('Updates')});
        updates.add(spin('interval', _('Update interval'), _('seconds'), 60, 3600, 30, 0));
        /* Translators: %s are local times, e.g. "Friday 19:00". */
        const pauseHint = fill(_('No requests from %s to %s, while the currency market is closed'),
            marketEdge(5), marketEdge(7));
        updates.add(toggle('pause-when-market-closed', _('Pause when the market is closed'), pauseHint));
        page.add(updates);

        // about
        const about = new Adw.PreferencesGroup({title: _('About')});
        about.add(new Adw.ActionRow({
            title: _('Rates source'),
            subtitle: 'AwesomeAPI — economia.awesomeapi.com.br',
        }));
        page.add(about);
    }
}

// The FX market closes Friday 17:00 and reopens Sunday 17:00, New York time.
// Shows that moment (this week's, so daylight saving is right) as weekday + time in the user's
// own time zone and locale.
function marketEdge(nyWeekday) {
    let tz;
    try {
        tz = GLib.TimeZone.new_identifier('America/New_York');
    } catch {
        tz = GLib.TimeZone.new_utc();
    }
    const today = GLib.DateTime.new_now(tz);
    const d = today.add_days(nyWeekday - today.get_day_of_week());
    const edge = GLib.DateTime.new(tz, d.get_year(), d.get_month(), d.get_day_of_month(), 17, 0, 0);
    return new Intl.DateTimeFormat(undefined, {weekday: 'long', hour: 'numeric', minute: '2-digit'})
        .format(new Date(edge.to_unix() * 1000));
}
