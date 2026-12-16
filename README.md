# Quanto

**Live exchange rates in your GNOME panel.**

![GNOME Shell 45–51](https://img.shields.io/badge/GNOME%20Shell-45%E2%80%9351-4A86CF?logo=gnome&logoColor=white)
![License: GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-blue)
![No API key](https://img.shields.io/badge/API%20key-not%20needed-success)

![Quanto menu open in the GNOME top bar](docs/example.png)
![Quanto menu showing the USD to BRL exchange rate and a 30-day chart](docs/screenshot.png)

Quanto shows the current exchange rate in the top bar. Click it to open a menu with:

- **Buy and sell rates**, plus the day's change, low and high
- **A 30-day chart**
- **A two-way converter** that accepts `100`, `1.234,50` or `1,234.50`
- **Alerts** when the rate rises or falls past a limit, or moves too much in one day
- **An hourly summary** notification (optional)

Click the big rate to copy it. Numbers, currencies, dates and times follow your system language.

## Supported currencies

Pick any two of **BRL, USD, EUR, GBP, CHF, CAD, AUD, JPY, CNY, ARS** as **From** and **To** in Preferences.

## Requirements

- GNOME Shell **45, 46, 47, 48, 49, 50 or 51**
- To build from source: `make`, `gettext` and `glib-compile-schemas`

```sh
sudo apt install make gettext libglib2.0-bin   # Debian / Ubuntu
sudo dnf install make gettext glib2-devel      # Fedora
```

## Installation

### From extensions.gnome.org

_Coming soon._

### From source

```sh
git clone https://github.com/ordepko/quanto.git
cd quanto
make install
```

Log out and back in (required on Wayland; on X11 you can press <kbd>Alt</kbd>+<kbd>F2</kbd>, type `r` and press <kbd>Enter</kbd>). Then enable it:

```sh
gnome-extensions enable quanto@ordepko.github.io
```

To open Preferences:

```sh
gnome-extensions prefs quanto@ordepko.github.io
```

### Uninstall

```sh
gnome-extensions disable quanto@ordepko.github.io
make uninstall
```

## Settings

| Setting | Default | Description |
|---|---|---|
| From / To | USD → BRL | Currency pair shown in the panel |
| Update interval | 5 min | How often to fetch the rate (1–60 min) |
| Alert above | off | Notify when the rate rises to this value |
| Alert below | off | Notify when the rate falls to this value |
| Alert on daily change | off | Notify when the day's change exceeds this percentage |
| Hourly summary | off | Show a notification with the rate every hour |
| Pause when market is closed | on | Skip updates from Friday 17:00 to Sunday 17:00 (New York time) |

## Privacy and rate source

Rates come from [AwesomeAPI](https://docs.awesomeapi.com.br/api-de-moedas), a free public API. **No API key or account is needed**, and Quanto makes no other network requests.

| Request | Endpoint | When |
|---|---|---|
| Current rate | `https://economia.awesomeapi.com.br/json/last/USD-BRL` | On each update (every 5 min by default) |
| 30-day history | `https://economia.awesomeapi.com.br/json/daily/USD-BRL/30` | At most once per hour, only when the menu is opened |

### Pairs that aren't quoted directly

- If AwesomeAPI quotes only the opposite direction, Quanto inverts it. For example, CHF→GBP comes from `GBP-CHF`.
- If neither direction is quoted, Quanto calculates the rate through USD. For example, GBP→CAD = `GBP-USD` ÷ `CAD-USD`. The current rate still takes one request, but the day's low and high aren't shown, and the chart needs two history requests.

## Development

```sh
make            # compile schemas and translations
make install    # copy to ~/.local/share/gnome-shell/extensions/
make pack       # build a zip for extensions.gnome.org
make clean      # remove build output
```

To test changes on Wayland without logging out, start a nested session:

```sh
dbus-run-session -- gnome-shell --nested --wayland   # GNOME 45–48
dbus-run-session -- gnome-shell --devkit             # GNOME 49+
```

Logs: `journalctl -f -o cat /usr/bin/gnome-shell`

## Translations

English is the default. Available translations: **Brazilian Portuguese** (`pt_BR`).

To add a language (replace `xx` with its code, e.g. `es`, `de`, `fr`):

```sh
make pot                                   # refresh po/quanto.pot
msginit -i po/quanto.pot -o po/xx.po -l xx # then translate po/xx.po
echo xx >> po/LINGUAS
```

After changing translatable strings, run `make update-po` to update every `.po` file.

Pull requests with new translations are welcome.

## License

Quanto is free software, released under the [GNU General Public License v2.0 or later](LICENSE).

Exchange rate data is provided by [AwesomeAPI](https://awesomeapi.com.br/). Quanto isn't affiliated with AwesomeAPI.
