# aircombat toolbar panel

The panel's HTML/JS/CSS (`html_ui/`) is plain text and goes into the
package as it is.  The panel *definition* (which puts the button into the
toolbar) is an XML file the sim has to compile into a binary
`InGamePanel_Aircombat.spb`; only the sim's own tools can do that.  It has
to be done once (and again only if `PackageSources/InGamePanels/*.xml`
changes); the result is kept in `prebuilt/` and `aircombat install` picks it
up from there.

## Building the definition once (FS2024, Windows or Linux/Proton)

1. In the sim: Options > General Options > Developers > **Developer Mode** on.
2. Dev Mode menu: **File > Open Project...** and pick `aircombat-panel.xml`
   in this folder (under Proton the Linux root is drive `Z:`, e.g.
   `Z:\home\<you>\...\aircombat\panel\aircombat-panel.xml`).
3. In the Project Editor: **Build All**.
4. The sim writes `Packages/aircombat-panel/InGamePanels/InGamePanel_Aircombat.spb`
   next to the project file.  Copy it to `prebuilt/InGamePanel_Aircombat.spb`
   (or run `node tools/take-panel-spb.js`).
5. Close the sim, then `aircombat install`.

The panel talks to the aircombat program over a WebSocket on
`127.0.0.1:51780`; `aircombat serve` (the default command) serves it.
`http://127.0.0.1:51780/` shows the same panel in a normal browser.
