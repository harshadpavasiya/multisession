# MultiSession – Multi Account Switcher

Website: https://harshadpavasiya.github.io/multisession/ · [Privacy policy](https://harshadpavasiya.github.io/multisession/privacy-policy.html)

Chrome extension (Manifest V3) for using several accounts on the same website in one window:
switch accounts in one click, or give a tab its own account.

## Features
- Save, switch, rename and delete accounts per website
- Separate-account tabs (two accounts of one site open side by side)
- Right-click "Open in new tab as…"
- Site groups (sites that share one login switch together)
- Colour labels and search
- Encrypted backup export/import

## Develop
1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → select this folder.
3. After code changes, click the reload icon on the extension card.

## Files
| File | Purpose |
|---|---|
| `manifest.json` | Extension manifest |
| `background.js` | Service worker: saving/switching accounts, site groups, backups, badge, messaging |
| `tab-isolation.js` | Separate-account tabs (per-tab network rules and cookie capture) |
| `menus.js` | Right-click menu |
| `cookie-utils.js` | Cookie parsing, shared by the worker and the page script |
| `palette.js` | Colour labels |
| `page-hook.js` | Runs in the page of a separate tab: own `document.cookie` and `localStorage` |
| `bridge.js` | Content script relaying between `page-hook.js` and the worker; tab title prefix |
| `popup.*` | Toolbar popup |
| `options.*` | Settings page (site groups, backup) |

## Test
`node tests/e2e/run.js` runs the real extension in Chrome against a small local test site
(`tests/e2e/server.js`) and checks every flow: switching accounts, separate-account tabs
(login, logout, API calls, `document.cookie`, `localStorage`, subdomains, links), switching inside
a separate tab, right-click open, cleanup and backups. Needs Node 22+ and Google Chrome;
add `--headed` to watch it.

## Release
- `python3 scripts/make_icons.py` – regenerate icons
- `python3 scripts/render_store_images.py` – regenerate store screenshots and promo tiles (needs Chrome and Pillow)
- `./scripts/package.sh` – build `dist/multisession-<version>.zip` for upload
- Store texts, permission justifications and the submit checklist: `store/listing.md`
- Privacy policy: `docs/privacy-policy.html`, published with GitHub Pages at https://harshadpavasiya.github.io/multisession/privacy-policy.html

## Contributing
`main` is protected: changes go through a pull request and need a review from @harshadpavasiya before they can be merged. Direct pushes to `main` are blocked.

## License
[MIT](LICENSE) © 2026 Pavasiya Infotech
