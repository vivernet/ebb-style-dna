# Third-party notices

Ebb Style DNA is distributed under the MIT License. This notice lists third-party runtime components in the macOS Apple Silicon application. The installed application also includes the upstream license files shipped with its npm packages and the Node.js `LICENSE` file, which includes the Node.js third-party license notices.

## Runtime packages

| Component | Version | License |
| --- | --- | --- |
| Node.js | 24.22.3 | MIT and third-party licenses in the Node.js distribution |
| sharp | 0.35.6 | Apache-2.0 |
| `@img/sharp-darwin-arm64` | 0.35.6 | Apache-2.0 |
| `@img/colour` | 1.1.0 | MIT |
| `@types/node` | 24.19.4 | MIT |
| `detect-libc` | 2.1.2 | Apache-2.0 |
| `semver` | 7.8.6 | ISC |
| `undici-types` | 7.24.6 | MIT |
| `@img/sharp-libvips-darwin-arm64` | 1.3.5 | LGPL-3.0-or-later; bundled library notices are in the package README |
| three | 0.180.0 | MIT |
| zod | 4.6.7 | MIT |

The libvips package includes the libraries and versions listed in its `versions.json`. Its README identifies their licenses, including LGPLv3 components (libvips, glib, fribidi, libexif, libheif, librsvg, pango and proxy-libintl), Cairo under MPL 1.1, and BSD/MIT/zlib/other permissively licensed components. These upstream notices and the exact `versions.json` are included beside this document in the DMG.

## LGPL component source and replacement

The app is open source and uses the `libvips-cpp` shared library distributed by the upstream sharp-libvips project. The LGPL-covered shared library can be replaced by a compatible modified build. Corresponding source and build scripts for the packaged release are available from the exact upstream package source revision and component versions:

- [`@img/sharp-libvips-darwin-arm64` 1.3.5 metadata and package](https://www.npmjs.com/package/@img/sharp-libvips-darwin-arm64/v/1.3.5)
- [sharp-libvips source at the package's published Git revision](https://github.com/lovell/sharp-libvips/tree/2f980c03e4bdb18da89c4761bfd9828d6b4dd158)
- [libvips 8.18.8 source](https://github.com/libvips/libvips/tree/v8.18.8)
- [GNU LGPL version 3](https://www.gnu.org/licenses/lgpl-3.0.html)
- [Cairo MPL 1.1](https://www.mozilla.org/en-US/MPL/1.1/)

The published source repositories include build scripts, dependency versions and upstream source references. This notice does not modify or replace the licenses of the bundled components.
