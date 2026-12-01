# Barudak Waluh edition (server-specific)

This file makes the project exclusive to the **Barudak Waluh** Discord server. On anything server-specific (pages, visuals, dashboards, roles, guest chat, round-2 features) this file wins over `PRD.md`, `DESIGN.md` and `WORKFLOW.md`. `AGENTS.md` always wins over this file.

## 1. Scope, server facts and overrides

The owner chose a **conventional community website**: clear sections, a fresh and warm look, and real interactivity and animation. It is not a themed or roleplay site, and it avoids a futuristic look.

Server facts (from the owner's screenshots and messages):

| Item | Value |
|---|---|
| Server name | barudak waluh |
| Guild ID | 1542413934403915876 |
| Invite | https://discord.gg/HnkvEJ7T9c |
| Roles | Owner, Staff, Customer, Server Bot |
| Bots (13) | Arcane, CIEL, Discortics, Dyno, FlaviBot, Jockie Music (4 instances), Koya, Make it a Quote, OwO, ProBot |
| Categories | INFORMATION, MAIN, VOICE CHANNELS, SUPPORT |
| Text channels seen | announcements, rules, welcome, goodbye, roles, chat-su, quote, arcade, media, links, music-request, voice-settings, manage, bug-report, help, ticket |
| Voice channels seen | Join to Create (creates temporary rooms through CIEL), WALUH, Support Room, plus the temporary rooms |
| Members at last look | 17 in total, 13 of them bots |
| Current website | https://barudakwaluh.netlify.app (single-page widget, see `WIDGET.md`) |
| Known fix | The server description joins the link to the sentence ("conversation.https://..."). Add a space so the link is clickable |

| ID | Override | Replaces |
|---|---|---|
| O1 | The palette is Dark Red (`DESIGN.md` section 11), fixed for the whole site and the dashboards. No light theme, no switcher | N5 and any system-theme rule |
| O2 | Default language is Indonesian (id), English (en) is secondary | Default in N4 |
| O3 | Guest chat consent model: members consent by posting in a channel whose topic and pinned message say it is shown on the website, and they can switch to an anonymous name at any time. This is how R9 (public or consented data) is met for that one channel | Consent model in C3, for that channel only |
| O4 | Personas map to server roles: Owner = Admin, Staff = Moderator, Customer = Member. Server Bot accounts never log in | PRD.md section 4 |
| O5 | Motion is richer than a calm site (entrance, reveals, micro-interactions) under the rules in `DESIGN.md` section 12 | Any older calm-motion rule |
| O6 | The site is production from the first release: no demo or sample data, no placeholders, no demo restrictions, security per `SECURITY.md` | Any preview behaviour |

Standard budgets (`PRD.md` section 8) apply to every page.

## 2. Concept and principles

A usual community website a newcomer understands at a glance: what the server is, what is inside, who is online, a way to ask questions, events, the team, FAQ, a join button. Fresh and warm: bold friendly type, rounded cards, generous spacing, the Dark Red palette. Interactive in ordinary ways: filters, tabs, a working chat box, switches, accordions, a copy button.

1. **Talk before you join.** The guest chat is the hero feature.
2. **Show life, not features.** Everything on screen is live (voice rooms, games, songs) or clearly stamped as sample.
3. **Privacy first.** Names and messages appear only with a clear public signal and an opt-out. Blurred bubbles stand in for everything else.
4. **Free to run.** Plain CSS and small TypeScript. Discord reads are cached and shared.
5. **One site, three roles.** Visitors get the public site, members get a personal dashboard, staff and owner get their desks.

## 3. Page structure (home)

| Section | Anchor | Shows | Interaction | Feature |
|---|---|---|---|---|
| Navigation | top | Logo, links (Isi server, Live, Tanya, Komunitas, Event, Tim, FAQ), language switch, Masuk, Join Discord | Anchor links with underline hover. Masuk opens the dashboard | BW-01 |
| Hero | top | Headline, short pitch, Join Discord and Tanya dulu buttons, online count with a pinging dot, two tilted floating cards | Staggered entrance, buttons | BW-01 |
| Banner | none | Red scrolling strip NONGKRONG • MABAR • MUSIK • GAME with a 3 px black outline | Pauses on hover | BW-01 |
| Isi server | isi | Six cards mapped from channel groups | Category chips: Semua, Ngobrol, Voice, Game, Info, Bantuan | BW-02 |
| Live | live | What is happening now | Tabs Voice, Game, Event, Jam ramai. Equalizer on busy rooms, Lagi live badge | BW-03, BW-23, BW-27 |
| Tanya | tanya | Guest chat and the blurred chat peek | Tabs Tanya langsung and Intip obrolan. Send a message. Quick questions | BW-04, BW-05 |
| Seru-seruan bareng | komunitas | Ulang tahun hari ini strip and six tabs | Mabar, Saran, Member of the week, Giveaway dan poll, Playlist, Showcase | BW-20 to BW-26, BW-31 |
| Event | event | Upcoming scheduled events | Ikut toggles to Terdaftar | BW-06 |
| Tim | tim | Owner and staff cards, booster wall | Hover lift | BW-07, BW-30 |
| FAQ | faq | Common questions | Animated accordion | BW-08 |
| Join | join | Large invite call to action, invite chip, short links | Salin copies the link. Join Discord | BW-09, BW-28 |
| Footer | none | Rules, privacy, language | Links | BW-01 |

The six Isi server cards map channel groups: Obrolan santai (chat-su, quote, media), Bikin room sendiri (Join to Create, voice-settings), Arcade (arcade), Musik bareng (music-request), Info dan aturan (announcements, rules, roles, links), Butuh bantuan (help, ticket, bug-report). The mapping lives in config. All copy is in `CONTENT.md`. The preview shows desktop only: in production every row wraps and every section stacks at phone width (BW-19).

## 4. Tanya dulu: the guest chat (BW-04, hero feature)

**Purpose:** someone who has not joined can talk a little with members, like greeting the person next to you before you sit down.

Discord setup (human steps H-16 to H-22 in `SETUP.md`):

- A public text channel named `ruang-tamu` (configurable) in the MAIN category, readable by everyone, slowmode 3 s. Its topic says that messages are shown on the website. A pinned message explains this and how to switch to an anonymous name.
- One webhook in that channel, stored as `WEBHOOK_TAMU`. Guest messages are posted as `Tamu · nickname` with a generic avatar.
- The bot needs View Channel, Read Message History and Manage Messages in that channel, plus the Message Content intent.

Guest flow (W layer):

1. The guest picks a nickname (3 to 20 letters, digits or spaces). Reserved words are blocked: owner, staff, admin, mod, bot, everyone, here, server.
2. Turnstile runs once per session. The server issues a signed guest cookie holding a random 128-bit ID and no personal data.
3. The guest sends up to 200 characters. Limits: 1 message per 3 s, 20 per day per session, 5 per minute per hashed IP. Links, attachments and mentions are rejected or stripped. A profanity filter (Indonesian and English lists in config) and a duplicate check apply. **Until the Staff dashboard exists (R1 and R2), tighten to 1 message per 10 s and 10 per day per session.**
4. W posts through the webhook with `wait=true` and `allowed_mentions` none, then stores (message_id, session_hash, nickname, created_at) in D1.
5. `GET /api/guest/thread` returns the last 30 messages of the channel with display names, role badges (Owner, Staff, Customer) and times. Cached for 4 s and shared by all visitors.
6. Members simply chat in the channel on Discord. Their messages show on the site within about 5 s.

Quick questions: three chips under the thread (Ada game apa aja, Gimana cara gabung, Siapa yang online) send their text as the guest's message.

Polling budget: 4 s while the guest typed in the last 60 s, 10 s otherwise, 30 s after 3 minutes idle, stop while the tab is hidden, stop after 15 minutes unless the guest interacts, at most 120 polls per session. Discord is called at most once per 4 s overall.

Quiet states: show how many people are online and the time of the last reply. If nobody replies within 2 minutes, show quick FAQ answers and a note that replies may come later. Never fake replies or typing indicators.

Privacy and safety:

- Members can switch to an anonymous name in the Member dashboard (name becomes Penghuni plus a colour), effective immediately for new views.
- Guests never see anything outside this channel.
- Stored for 7 days only: session hash, nickname, message IDs. No IP addresses, no fingerprints.
- Moderation in the Staff dashboard: delete a message, mute a guest session for 1 h, 24 h or permanently, and the Tutup chat tamu switch (guests become read-only).
- Before R3, moderation happens in Discord (staff delete messages in the channel, AutoMod rules guard it) and the agent MUST write the exact one-line command that closes the guest chat into `RUNBOOK.md`.
- Guests may be of any age. Collect no personal data, offer no private messages, and show the community rules link above the box.

Acceptance criteria:

- A guest message reaches the Discord channel within 2 s and appears in the thread within 6 s.
- A member reply appears in the thread within 6 s.
- Mentions, links and attachments from guests never reach Discord.
- A muted session gets 403 and a calm message. With the chat closed, posting returns 503 and the box is read-only.
- With Discord unreachable, the thread shows cached messages marked stale and posting is disabled.

## 5. Live status and Intip obrolan

**Live (BW-03).** Tabs on the home page. The online counter shows people only: online members minus the hidden bot list.

| Tab | Shows | Source | Refresh |
|---|---|---|---|
| Voice | Each voice channel with who is inside and a state (Ramai, Sepi), the Join to Create entry, equalizer bars on busy rooms | Widget JSON | 60 s |
| Game | Games being played with player counts and icons, and a Lagi live badge (BW-27) | Widget game field, B1, B2 | 60 s |
| Event | The next scheduled event with date and time | D8 | 300 s |
| Jam ramai | Average people online by hour for 4 weeks, a hint naming the three busiest consecutive hours, an estimate label (BW-23) | hourly_stats | 600 s |

When Discord is unreachable the tab shows the last cached data marked as outdated, or an honest unavailable state, never invented data. Temporary rooms made by the Join to Create bot appear only when the widget lists them (they must allow Everyone to connect). Locked rooms stay hidden by design.

**Intip obrolan (BW-05).**

- Source channel: chat-su (configurable).
- Default view shows blurred bubbles: the right rhythm and relative length but no readable text, plus a count of messages in the last 10 minutes.
- A member who turned on Show my messages in Intip obrolan (Member dashboard or the /intip command) has readable bubbles. Everyone else stays blurred.
- All text is delayed by 60 s, mentions and links are removed, attachments are never shown, deleted messages disappear on the next refresh. Blurred bubbles carry no avatars.
- Acceptance: with no opted-in members, no message text exists in the HTML, the JSON or the logs.

## 6. Roles and dashboards

`/dashboard` shows the view for the highest role: Owner, then Staff, then Customer. Staff and Owner can also open the Member view. Role IDs live in config. Server Bot accounts never log in. People without a role see the visitor site. The role switcher in the design preview is a demo only and does not exist in production.

| Capability | Visitor | Member | Staff | Owner |
|---|---|---|---|---|
| Home sections and live status | yes | yes | yes | yes |
| Guest chat as a guest | yes | use Discord | use Discord | use Discord |
| Member dashboard (profile, privacy, data) | no | yes | yes | yes |
| Staff queue and guest chat tools | no | no | yes | yes |
| Timeout and kick | no | no | yes | yes |
| Ban and unban | no | no | configurable, default no | yes |
| AutoMod rules | no | no | view | edit |
| Publish announcements | no | no | draft | approve and publish |
| Edit website text | no | no | propose | yes |
| Module switches | no | no | no | yes |
| Close the guest chat | no | no | yes | yes |
| Bot list, health, quota meter | no | no | view | yes |

**Dashboard Member (BW-10)**

| Section | Holds | Source | Phase |
|---|---|---|---|
| Profil | Avatar, display name, role badge, member since, profile colour (4 choices) | OAuth identify, guild member, D1 profiles | P1 |
| Privasi | Switches: name in guest chat, messages in Intip obrolan, song and game, show me as a booster, show my Live badge. A Tersimpan note flashes on change | D1 consents | P1 |
| Event saya | Events I joined with their status | D1 | P1 |
| Data saya | Export my data as JSON, delete my data | N8 | P1 |
| Kartu saya | Member card preview (name, role, member since, favourite game, colour) with download and share (BW-29) | Client-side canvas | P2 |
| Ulang tahun | Day and month, public switch (BW-25) | D1 | P2 |
| Checklist anggota baru | Welcome steps with a progress bar (BW-32) | D1 | P2 |
| Laporan saya | Status of my reports, appeals and tickets with the public staff note (BW-34) | D1 | P1 |
| Aktivitas saya | My open mabar posts, ideas and showcase uploads with status | D1 | P2 |

No levels or XP: leveling bots hold those. Link to the leveling bot's own page if wanted.

**Dashboard Staff (BW-11)**

| Section | Holds | Source | Phase |
|---|---|---|---|
| Antrean | Reports, appeals and tickets with status New, Working, Done (click to advance). Assignee and internal notes | D1 queue_items, staff_notes | P1, notes P2 |
| Tanya langsung | Delete a message, mute a guest session, the Tutup chat tamu switch | Bot REST, D1 | P1 |
| Actions | Timeout and kick, always with a reason. Ban only if staffCanBan is true | H2 | P1 |
| Peringatan raid | Banner with quick actions and undo (BW-33) | Scheduler | P1 |
| Persetujuan unggahan | Pending showcase items with Setujui and Tolak (BW-31) | D1 | P2 |
| Status saran | Set New, Planned, Doing, Done or Declined, merge duplicates (BW-22) | D1 | P1 |
| Moderasi mabar | Remove a post or a join (BW-20) | D1 | P1 |
| Member lookup | Roles, join date, notes, history | Discord REST, mod_actions | P2 |
| Drafts | Announcement and event drafts for Owner approval | D1 | P2 |

**Dashboard Owner (BW-12)**

| Section | Holds | Source | Phase |
|---|---|---|---|
| Kuota harian | Daily request meter with a marker at 70 percent (free limit 100,000 per day) | N3 | P1 |
| Kesehatan | Discord API, webhook, Message Content intent, guest chat switch | N3 | P1 |
| Bot server (BW-13) | Name, purpose, online state and dashboard link of each bot | Widget, D1 bot_roster | P1 |
| Teks website (BW-14) | Edit the homepage headline, FAQ, team bios and card text with a live preview | D1 site_content | P2 |
| Giveaway dan poll | Create, end early, reroll (BW-24) | D1 | P1 |
| Member of the week | Open or close nominations, announce now, undo (BW-21) | D1 | P1 |
| Link pendek | Clicks per source per day (BW-28) | D1 | P1 |
| Welcome dan raid | Auto-role switch, thresholds, lockdown option (BW-32, BW-33) | D1 flags | P2 |
| Perks dan playlist | Edit the perks table and the playlist embed URL (BW-26, BW-30) | D1 | P2 |
| Jam ramai | The best-time chart with raw numbers (BW-23) | hourly_stats | P1 |
| Team | Staff list, role changes inside an allow-list, permission toggles such as staffCanBan | Discord REST | P2 |
| Safety | AutoMod editor, audit trail, announcement approval | H3, H4, G1 | P2 |

**Bot list.** Bots are not users. Each bot shows its online state (bots appear as online members in the widget), a purpose label and a link to its official dashboard or help page. Prefilled: Jockie Music (music), CIEL (temporary voice rooms), Make it a Quote (quote images). The Owner fills in the rest. Bots are always excluded from people counts, lists and consent.

## 7. Round-2 feature rules (BW-20 to BW-34)

- **Mabar finder (BW-20).** Game up to 40 characters, note up to 140, start from now up to 24 h ahead, slots 2 to 10. The thread lives in the forum channel `channels.lfg`. Join and Leave are message buttons handled by the interactions endpoint and also work from the site. No links, mentions disabled, profanity filter on.
- **Member of the week (BW-21).** The week starts Monday 00:00 in the configured time zone (default Asia/Jakarta). Nomination reason up to 140 characters. Voters must have been members for at least 7 days (configurable). Vote counts stay hidden until the winner is announced. A tie goes to the nominee with the earliest first nomination unless the Owner decides. The role ID is in config and the bot role must sit above it. The winner is announced through a webhook.
- **Suggestion board (BW-22).** Title up to 80 characters, details up to 500. One vote per member per idea. Staff can merge duplicates. A Done idea can be announced (setting). Each idea mirrors to a forum thread that receives status updates.
- **Best time to join (BW-23).** Hours use the configured time zone. The hint names the three busiest consecutive hours and always carries the label estimate. Show at least 7 days of data before the chart appears.
- **Giveaways and polls (BW-24).** Prize text up to 100 characters, duration up to 14 days, 1 to 5 winners, optional required role. One entry per account, bots excluded. The draw uses a cryptographic random choice, and the entrant count and a draw record are stored for audit. Polls use Discord's native poll in the channel when available and the site shows the results.
- **Birthdays (BW-25).** Never store the year. Never show a birthday unless the member turned public on. The greeting has mentions disabled.
- **Community playlist (BW-26).** Song links may only point to Spotify or YouTube. One suggestion per member per day. Add the embed hosts to the CSP only when this ships (verify them first). The playlist does not control any music bot.
- **Live stream badge (BW-27).** Needs the member to be in Lanyard and to have the song and game switch on. Links are validated against Twitch and YouTube hosts.
- **Short links (BW-28).** Sources are lowercase letters, digits and hyphens, 2 to 20 characters. Unknown sources count under other. Known crawler user agents are not counted. Examples: /join, /join/tiktok, /join/instagram, /join/youtube.
- **Member card (BW-29).** Only data the member already chose to show. PNG at 1080 by 1350. No server upload, no storage.
- **Booster wall (BW-30).** Uses the boost start date in member data and needs the Server Members intent. Members can hide themselves. Shows a perks table and the boost count.
- **Showcase (BW-31).** PNG, JPEG or WebP up to 5 MB and 4000 px per side. Clip links only from YouTube or Twitch. 3 uploads per day. Caption up to 120 characters. Metadata removed and images resized to at most 1600 px. Every item needs staff approval. The author can delete their own item. Reported items go back to the queue.
- **Welcome flow (BW-32).** Steps: read the rules (auto), pick a role (auto when the member holds any self-assign role), say hi in chat (self-reported), join a voice room (self-reported). The auto-role grants Customer after step 1 only when `welcome.autoRole` is on. Coordinate with the Discortics bot so the two do not both assign roles. The welcome message goes through a webhook with mentions off.
- **Raid alert (BW-33).** Thresholds in config (default 5 joins in 10 minutes, or 3 accounts younger than 3 days). The check runs every 5 minutes by listing recent members, fine for servers under about 1,000 members. Larger servers use the optional gateway bot (K1). Raising the verification level needs the broad Manage Server permission, so it is off by default. Without it the button only closes the guest chat and shows the steps to follow in Discord. Every action is logged with a reason and shows the previous value so it can be undone.
- **Report status (BW-34).** Statuses New, Working, Done. The public note is up to 300 characters. DM notifications are opt-in and failures are ignored.

## 8. Scheduler, intents, permissions

See `DESIGN.md` section 9 for the scheduler. Intents needed: Message Content (guest chat, peek, feeds) and Server Members (raid check, booster wall, welcome role check). Bot permissions beyond the basics: Manage Roles (Member of the week, welcome auto-role), Create Public Threads, Send Messages in Threads and Manage Threads (mabar finder and ideas), Manage Messages in the guest channel. Manage Server only if the lockdown verification option is switched on.

## 9. Build order, setup, open questions

- Release order and tasks: `WORKFLOW.md`.
- Human steps (H-01 to H-30): `SETUP.md`.
- Open questions and decisions: `DECISIONS.md`.
