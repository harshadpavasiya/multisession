# Chrome Web Store listing – MultiSession

Copy these texts into the Chrome Web Store Developer Dashboard
(https://chrome.google.com/webstore/devconsole). Images are in `store/images/`.

## Publisher (same account as "Drink Water Reminder")

| Field | Value |
|---|---|
| Publisher / developer name | Pavasiya Infotech |
| Contact email | pavasiyainfotech@gmail.com |
| Address | Kathodara, Surat, Gujarat 394326, India |
| Trader status | Non-trader (as on the existing listing) |
| Website | none listed — optional |

Publish MultiSession from the same developer account that published
"Drink Water Reminder", so it appears under the same publisher.

---

## 1. Store listing tab

**Name** (from manifest, max 75 characters)
> MultiSession - Multi Account Switcher

**Summary** (from manifest, max 132 characters)
> Use many accounts on the same website in one window. Switch in one click, or give each tab its own account.

**Category:** Productivity → Tools
**Language:** English

**Description**

```
Use several accounts on the same website without logging out, all in one browser window.

MultiSession saves each login once. After that you can switch between your accounts in one click, or open a tab that uses a different account, so two accounts can be open side by side.

SWITCH IN ONE CLICK
• Save as many accounts per website as you like
• Click an account to switch to it; the page reloads already logged in
• Your current login is saved automatically before every switch

A DIFFERENT ACCOUNT IN EVERY TAB
• Open a separate tab with another account and use both at the same time
• The tab title shows which account a tab uses, for example "[Work] Inbox"
• Links you open from that tab keep the same account
• "+ New account in this tab" starts a fresh login in a separate tab without touching your other tabs

RIGHT-CLICK MENU
• Right-click a link or page and choose "Open in new tab as…" any saved account

SITE GROUPS
• Websites that share one login (for example a service with separate mail and video domains) switch together
• Comes with groups for popular services; add your own in Settings

ORGANISE
• Colour labels shown in the popup, the toolbar badge and the tab title
• Search when you have many accounts
• Rename and delete accounts at any time

BACKUP AND RESTORE
• Export all accounts to one file, protected with a password (AES-256 encryption)
• Import on any computer

PRIVATE BY DESIGN
• Everything is stored on your computer only
• No servers, no analytics, no tracking, no ads
• Open-ended permissions are used only to save, restore and separate logins

How to use
1. Log in to a website with your first account.
2. Click the MultiSession icon, then "+ New session" (switch in this tab) or "+ New separate tab" (keep both open).
3. Log in with your other account.
4. Click the MultiSession icon any time to switch.

Known limits
• Separate tabs return to normal after the browser restarts; your accounts stay saved.
• A few websites keep their login in IndexedDB or in a background service worker; separate tabs may not work fully on those sites.
```

**Images to upload** (`store/images/`)

| Field | File | Size |
|---|---|---|
| Screenshots (up to 5) | `screenshot-1-switch.png`, `screenshot-2-separate-tabs.png`, `screenshot-3-right-click.png`, `screenshot-4-groups-backup.png` | 1280×800 |
| Small promo tile | `promo-small-440x280.png` | 440×280 |
| Marquee promo tile (optional) | `promo-marquee-1400x560.png` | 1400×560 |
| Store icon | `icons/icon128.png` | 128×128 |

Regenerate images after UI changes: `python3 scripts/render_store_images.py`

---

## 2. Privacy practices tab

**Single purpose**
> MultiSession lets the user sign in to several accounts on the same website in one browser window, by saving and restoring each account's login data (cookies and site storage) and by giving individual tabs their own account.

**Permission justifications**

| Permission | Justification |
|---|---|
| `cookies` | A website login is stored in cookies. The extension saves the cookies of the current site as an account and restores them when the user switches accounts. |
| `storage` | Stores the user's saved accounts, account names, colour labels and site groups locally on the device. |
| `tabs` | Reads the URL of the active tab to know which website's accounts to show, reloads the tab after a switch, and opens new tabs for separate accounts. |
| `scripting` | Saves and restores the website's localStorage/sessionStorage (part of some logins) when switching, and registers the content scripts that keep a separate tab's login apart. |
| `webRequest` | In a tab that uses its own account, reads cookies that the website sets in responses so they are saved to that tab's account instead of the shared browser login. Observational only; requests are not blocked. |
| `declarativeNetRequestWithHostAccess` | In a tab that uses its own account, sends that account's cookies to the website and keeps the website's new cookies out of the shared browser login. Rules apply only to that tab and that website. |
| `contextMenus` | Adds the right-click item "Open in new tab as…" to open a link or page with a chosen account. |
| Host permission `<all_urls>` | The user decides which websites to use multiple accounts on, so the extension cannot know them in advance. Access is used only on sites where the user saves, switches or separates accounts. |

**Remote code:** No, I am not using remote code. (All code is included in the package.)

**Data usage** – tick:
- [x] **Authentication information** (login cookies of the sites the user saves accounts for)
- [x] **Website content** (localStorage/sessionStorage of those sites)

Then certify all three:
- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

> The data never leaves the device; it is declared because the extension handles it locally.

**Privacy policy URL:** https://harshadpavasiya.github.io/multisession/privacy-policy.html
(source: `docs/privacy-policy.html`, served by GitHub Pages)

---

## 3. Test instructions for the reviewer (Distribution → Test instructions)

```
No account or login with the developer is needed. Use any website where you have two accounts, or a site where you can create free test accounts.

1. Open the website and log in with account A.
2. Click the MultiSession toolbar icon → "+ New session". The site reloads logged out.
3. Log in with account B.
4. Click the icon and click the first account: the site reloads logged in as account A.
5. Click the icon → "+ New separate tab": a new tab opens logged out. Log in with another account; the first tab keeps its own account. The new tab title starts with "[Account N]".
6. Right-click a link on the site → "Open link in new tab as" → choose an account.
7. Settings (the "Backup" button in the popup) shows site groups and encrypted backup export/import.
```

---

## 4. Before you submit – checklist

- [x] Publisher name, email and address filled in (`docs/privacy-policy.html`, `manifest.json` author).
- [x] Privacy policy published on GitHub Pages: https://harshadpavasiya.github.io/multisession/privacy-policy.html — paste it in the Privacy tab. (Required because MultiSession handles login cookies.)
- [x] Developer account: use the existing Pavasiya Infotech account (already registered). Make sure 2-step verification is on.
- [ ] Search the store for the name "MultiSession" and choose another name if it is taken or too similar to an existing extension.
- [ ] Test the packaged build: load `dist/` zip contents with "Load unpacked" and test on at least two real websites, including logging in inside a separate tab.
- [ ] Build the upload file: `./scripts/package.sh` → `dist/multisession-<version>.zip`.
- [ ] For every update, raise `"version"` in `manifest.json` before packaging.
- [ ] Expect a longer review: extensions that use `cookies`, `webRequest` and access to all sites get an in-depth review. Clear justifications (above) help.
