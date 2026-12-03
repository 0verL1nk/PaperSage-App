# Third-party notices for PaperSage browser LaTeX assets

## SyncTeX

The browser pdfTeX and XeTeX engines link the SyncTeX controller from TeX Live
(`texk/web2c/synctexdir` at commit `ef78b612ce99951b9f133e389d2ea84f80d7f2cc`)
to emit `<jobname>.synctex.gz` during compilation.

- Project: https://github.com/TeX-Live/texlive-source
- License: MIT. The complete copyright and permission notice is in
  [`synctex-LICENSE.txt`](./synctex-LICENSE.txt).
- The engine binaries remain AGPL-3.0 as a whole (see [`LICENSE`](./LICENSE));
  the SyncTeX notice is retained for the linked component.

## CM-Super Type 1 font map

The CM-Super T1 font map appended to `pdftex.map` is derived from the `cm-super-t1.map` file distributed by the TeX Live `cm-super` package.

- Project: https://ctan.org/pkg/cm-super
- CTAN source archive: https://mirrors.ctan.org/fonts/ps-type1/cm-super.zip
- License: GPL-2.0-or-later, with a special exception for embedding the font programs in generated PDF/PostScript output. Consult the package's `README` and `LICENSE` in the source archive for the complete terms.
- The map references CM-Super `.pfb` and `.enc` files supplied through the configured TeX Live resource profile; this notice covers the bundled map data only.
