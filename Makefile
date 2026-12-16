# Needs: glib-compile-schemas, gettext (msgfmt, xgettext, msgmerge), gnome-extensions.
#   sudo apt install gettext libglib2.0-bin gnome-shell
UUID    := quanto@ordepko.github.io
DOMAIN  := quanto
SOURCES := extension.js prefs.js format.js pairs.js
LANGS   := $(shell cat po/LINGUAS)
MO      := $(foreach l,$(LANGS),locale/$(l)/LC_MESSAGES/$(DOMAIN).mo)
DEST    := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: all pot update-po pack install uninstall clean

all: schemas/gschemas.compiled $(MO)

schemas/gschemas.compiled: schemas/*.gschema.xml
	glib-compile-schemas --strict schemas

locale/%/LC_MESSAGES/$(DOMAIN).mo: po/%.po
	@mkdir -p $(dir $@)
	msgfmt --check -o $@ $<

# Regenerate the template after changing translatable strings.
pot:
	xgettext --from-code=UTF-8 --language=JavaScript --add-comments=Translators: \
		--package-name=quanto --output=po/$(DOMAIN).pot $(SOURCES)
	xgettext --from-code=UTF-8 --join-existing --output=po/$(DOMAIN).pot schemas/*.gschema.xml

update-po: pot
	for l in $(LANGS); do msgmerge --update --backup=none po/$$l.po po/$(DOMAIN).pot; done

# Zip ready for extensions.gnome.org (compiles translations itself).
pack:
	gnome-extensions pack --force --podir=po --extra-source=format.js --extra-source=pairs.js --extra-source=LICENSE .

install: all
	mkdir -p $(DEST)
	cp -r metadata.json $(SOURCES) LICENSE schemas locale $(DEST)/
	@echo "Installed. Log out and back in (Wayland), then: gnome-extensions enable $(UUID)"

uninstall:
	rm -rf $(DEST)

clean:
	rm -rf locale schemas/gschemas.compiled *.shell-extension.zip
