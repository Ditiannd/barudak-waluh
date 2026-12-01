# The widget page that is live today

A single file, `index.html`, live at https://barudakwaluh.netlify.app. It reads Discord's public widget JSON for the server and renders a red and black card. It stays until release R1 replaces it (`WORKFLOW.md`).

## Behaviour

- Server name, member count (people only) and the server icon and description read from the invite lookup. `SERVER_ICON` and `SERVER_DESCRIPTION` can override them.
- Voice channels in Discord's own order: lowest position first, and when two share a position the older one first. Temporary rooms show only if Everyone can join them. Locked rooms stay hidden by design.
- Mini avatars of who is inside each voice channel (up to 4, then +N). Hovering shows the name. A letter tile appears when there is no picture.
- Online member list with avatar and status dot (online, idle, do not disturb).
- The 13 server bots are hidden from the member list, the counts and the voice avatars. Matching ignores capitals, spaces, emoji and symbols, so "ProBot" and "Discortics" match even with decorations.
- Game name with its logo from Discord's public game list, a gamepad icon fallback, and a manual `GAME_ICONS` override.
- Song line with animated bars for people added through Lanyard (`LANYARD` maps a name as shown in the widget to a user ID). They must join the Lanyard server. None are added yet.
- Invite chip with a Copy button and a red Join button, using `INVITE`.
- The card follows the visitor's light or dark setting (red and black dark, white and red light), with no toggle.
- Refreshes every 60 s (songs every 20 s). Shows sample data and a notice if Discord cannot be reached (behaviour of this prototype only, not allowed in the new site).

## Settings at the top of the script

| Setting | Value or purpose |
|---|---|
| GUILD_ID | 1542413934403915876 |
| INVITE | https://discord.gg/HnkvEJ7T9c |
| SERVER_ICON, SERVER_DESCRIPTION | Optional overrides |
| HIDE_MEMBERS | Arcane, CIEL, Discortics, Dyno, FlaviBot, Jockie Music, Jockie Music (1), Jockie Music (2), Jockie Music (3), Koya, Make it a Quote, OwO, ProBot |
| GAME_ICONS | Optional manual logos, for example `{ "VALORANT": "valorant.png" }` |
| LANYARD | Optional, for example `{ "name": "123456789012345678" }`. Needs the person's consent |

## Known limits

- The widget feed has no roles, so bots are hidden by name, not by role.
- The feed only lists voice channels that Everyone can join.
- Song titles cannot come from the widget feed. They need Lanyard.
- The page cannot be hosted as a Claude artifact because published pages block requests to Discord. It must run from a normal host.
- **Do not reuse this file's structure or its sample-data fallback in the new site.** The new site shows real cached data or an honest unavailable state, never invented data (`PRODUCTION.md` section 2).
