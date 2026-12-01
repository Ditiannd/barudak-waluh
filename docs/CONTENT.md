# UI copy (Indonesian first, English draft)

Source of truth for the i18n catalogs `id.json` and `en.json`. Indonesian is the default. The English column is a **draft for the owner to review**. Placeholders in square brackets are filled with real data or by the Owner in the website text editor (BW-14). Tone: the preview uses a relaxed second-person voice ("kamu", "buat"). The tone is an open question (`DECISIONS.md` section 5): casual (lo and gue), friendly (aku and kamu) or neutral. Strings marked **preview only**, and every bracketed placeholder, must not ship (`PRODUCTION.md` section 2).

## 1. Navigation and hero

| Place | Indonesian | English (draft) |
|---|---|---|
| Nav links | Isi server, Live, Tanya, Komunitas, Event, Tim, FAQ | What is inside, Live, Ask, Community, Events, Team, FAQ |
| Nav buttons | Masuk, Join Discord | Log in, Join Discord |
| Hero badge | Komunitas Discord santai | A relaxed Discord community |
| Hero headline | Tempat nongkrong online buat barudak. | The online hangout for the crew. |
| Hero pitch | Ngobrol santai, mabar, dengerin musik, dan main game bareng. Belum join? Tanya dulu langsung ke penghuninya. | Chat, play together, listen to music and game. Not joined yet? Ask the members first. |
| Hero buttons | Join Discord, Tanya dulu | Join Discord, Ask first |
| Online line | {n} orang online sekarang | {n} people online now |
| Hero live card | Lagi rame sekarang: Support Room, 1 orang. WALUH, kosong. VALORANT, 1 main | Busy right now: Support Room, 1 person. WALUH, empty. VALORANT, 1 playing |
| Hero chat card | Hai, servernya seru beneran? / Seru kok, sini mampir! | Hi, is the server really fun? / It is, come on in! |
| Banner (decorative) | NONGKRONG • MABAR • MUSIK • GAME | HANG OUT • PLAY • MUSIC • GAMES |

## 2. Isi server

Heading: Isi servernya apa aja? (What is inside the server?). Helper: Klik kategori buat nyaring. (Click a category to filter.) Chips: Semua, Ngobrol, Voice, Game, Info, Bantuan.

| Tag | Title | Text | Channels |
|---|---|---|---|
| Ngobrol | Obrolan santai | Ngobrol bebas, bagi-bagi quote, dan pamer media. | #chat-su #quote #media |
| Voice | Bikin room sendiri | Masuk ke Join to Create, ruangmu langsung jadi. Atur dari #voice-settings. | Join to Create #voice-settings |
| Game | Arcade | Main game seru dan adu skor bareng. | #arcade |
| Voice | Musik bareng | Request lagu dan dengerin bareng di voice. | #music-request |
| Info | Info dan aturan | Pengumuman, aturan, role, dan link penting. | #announcements #rules #roles #links |
| Bantuan | Butuh bantuan? | Lapor bug, buka tiket, atau tanya staff. | #help #ticket #bug-report |

English drafts: Casual chat (chat freely, share quotes, show off media), Make your own room (enter Join to Create and your room appears; manage it in #voice-settings), Arcade (play fun games and compare scores), Music together (request songs and listen together in voice), Info and rules (announcements, rules, roles and important links), Need help? (report a bug, open a ticket or ask the staff).

## 3. Live

Heading: Lagi ngapain di server? (What is going on in the server?). Sub: Update langsung dari Discord. (Live from Discord.) Tabs: Voice, Game, Event, Jam ramai.

| Tab | Item (badge, title, meta) |
|---|---|
| Voice | Ramai, Support Room, 1 orang di dalam / Sepi, WALUH, Kosong / Buka, Join to Create, Masuk buat bikin room sendiri |
| Game | Main, VALORANT, 1 pemain sekarang / Lagi live, [NAMA] di Twitch, Sedang streaming dan membagikan link |
| Event | Segera, [NAMA EVENT], [TANGGAL] · [JAM] |
| Jam ramai | Hint: Biasanya paling ramai jam {h}.00 sampai {h+3}.00. Note: Rata-rata orang online per jam selama 4 minggu terakhir. Ini perkiraan. Not enough data: Data belum cukup. Preview only: ", dan data di preview ini contoh" |

English drafts: Busy, Quiet, Open, Playing, Live now, Soon. Hint: Usually busiest from {h}:00 to {h+3}:00. Note: Average people online per hour over the last 4 weeks. This is an estimate. Not enough data yet.

## 4. Tanya

| Place | Indonesian | English (draft) |
|---|---|---|
| Heading | Belum join? Tanya dulu. | Not joined yet? Ask first. |
| Body | Ngobrol sama penghuni tanpa daftar. Pesanmu muncul di channel publik #ruang-tamu dan dibalas langsung dari Discord. | Talk to members without signing up. Your message appears in the public channel #ruang-tamu and is answered right from Discord. |
| Rules line | Tanpa akun. Tanpa link atau file. Dimoderasi staff. | No account. No links or files. Moderated by staff. |
| Tabs | Tanya langsung, Intip obrolan | Ask live, Peek at the chat |
| Sample thread (preview only) | Tamu · Raka: Hai, servernya seru beneran? / Penghuni · Owner: Seru kok. Mampir aja ke voice. | Guest · Raka: Hi, is the server really fun? / Member · Owner: It is. Drop by a voice room. |
| Quick questions | Ada game apa aja? / Gimana cara gabung? / Siapa yang online? | What games are there? / How do I join? / Who is online? |
| Input | Placeholder: Tulis pesan, maksimal 200 karakter. Button: Kirim | Write a message, 200 characters max. Send |
| Sample reply (preview only) | Penghuni · contoh balasan: Makasih udah mampir! Ini balasan contoh di preview. | Sample reply label and text |
| Peek note | Intip #chat-su. Nama dan isi pesan cuma terbaca kalau membernya mau tampil. | Peek at #chat-su. Names and messages are readable only if the member chose to show them. |
| Blurred bubble | Pesan member yang memilih tidak tampil | A message from a member who chose not to show |
| Sample peek (preview only) | Ada yang mau mabar malam ini? / Gas, aku ikut. | Anyone up for a game tonight? / Count me in. |
| States | Chat ditutup (read-only banner), Sesi dibisukan, Ditutup sementara | Chat closed, Session muted, Temporarily closed |

## 5. Komunitas (Seru-seruan bareng)

Heading: Seru-seruan bareng (Fun together). Sub: Cari teman main, kasih saran, pilih member of the week, dan lainnya. Strip: Ulang tahun hari ini: [NAMA]. Tabs: Mabar, Saran, Member of the week, Giveaway dan poll, Playlist, Showcase.

| Tab | Note | CTA | Items (title, meta, tag, buttons) |
|---|---|---|---|
| Mabar | Cari teman main. Ajakan tutup sendiri 2 jam setelah mulai. | Buat ajakan | VALORANT · santai, Jam 20.00 · 2 dari 5 slot terisi / Minecraft · bangun base, Jam 21.30 · 1 dari 4 / Arcade · adu skor, Sekarang · 1 dari 3. Tag Terbuka. Buttons Gabung, Keluar |
| Saran | Satu suara per member. Staff yang mengubah status. | Kirim saran | Channel foto hewan peliharaan (12 dukungan, Planned) / Event bulanan: turnamen mini (9, Doing) / Role warna buat member aktif (21, Done). Buttons Dukung, Didukung |
| Member of the week | Nominasi dan voting dibuka Senin sampai Sabtu. Jumlah suara disembunyikan, hasil diumumkan Minggu. | Nominasikan | [NAMA 1..3], Alasan: [alasan singkat], tag Nominasi. Buttons Vote, Sudah vote |
| Giveaway dan poll | Satu entri per akun. Pemenang diundi acak dan diumumkan di Discord. | none | Giveaway: [HADIAH], Berakhir [TANGGAL] · 1 pemenang (Ikut, Terdaftar) / Poll: VALORANT and Poll: Minecraft, Game buat mabar Sabtu (Pilih, Dipilih) |
| Playlist | Usulkan lagu, yang paling banyak vote masuk playlist. Playlist ini tidak mengendalikan bot musik. | Tambah lagu | [JUDUL LAGU n], [ARTIS] · n vote, tag Usulan. Buttons Vote, Sudah vote. Embed area: [Embed playlist Spotify atau YouTube ditaruh di sini] |
| Showcase | Foto dan klip dari member. Setiap unggahan dicek staff dulu. | Unggah | [Judul screenshot], Oleh [NAMA], Disetujui / [Judul klip], Menunggu persetujuan staff, Menunggu. Button Lihat |

English drafts follow the same structure: Looking for a game, Suggestions, Member of the week, Giveaways and polls, Playlist, Showcase.

## 6. Event, Tim, FAQ, Join, footer

| Place | Indonesian | English (draft) |
|---|---|---|
| Event heading | Event yang bakal datang | Upcoming events |
| Event helper | Klik Ikut buat daftar. (Preview only: Contoh tampilan.) | Click Join to sign up. |
| Event cards | Mabar malam minggu (Voice · [JAM]), Nobar bareng (Voice · [JAM]), Turnamen arcade (#arcade · [JAM]). Date block [TGL] [BLN]. Buttons Ikut, Terdaftar | Saturday game night, Watch party, Arcade tournament. Join, Joined |
| Tim heading | Kenalan sama timnya | Meet the team |
| Team cards | Owner, Staff, Staff, [NAMA], [Bio singkat, ditulis sendiri oleh orangnya] | Same, [NAME], [Short bio written by the person] |
| Booster | Terima kasih, para booster. Booster membantu server dapat fitur lebih. Perks: [PERKS DARI SERVER]. Tiap member bisa menyembunyikan namanya. Button Boost server | Thanks to our boosters. Boosters help the server unlock more features. Perks: [SERVER PERKS]. Each member can hide their name. Boost the server |
| FAQ heading | Pertanyaan umum | Common questions |
| FAQ 1 | Gimana cara join? Klik Join Discord, login pakai akun Discord, lalu masuk. Nggak perlu daftar di website. | How do I join? Click Join Discord, log in with your Discord account, then enter. No sign-up on the website. |
| FAQ 2 | Harus punya akun Discord? Ya. Kalau belum punya, bikin gratis di discord.com. | Do I need a Discord account? Yes. If you do not have one, create it for free at discord.com. |
| FAQ 3 | Bisa ngobrol sebelum join? Bisa, lewat Tanya dulu. Pesanmu muncul di channel publik dan dibalas penghuni. | Can I chat before joining? Yes, through Ask first. Your message appears in a public channel and members reply. |
| FAQ 4 | Data apa yang disimpan? Cuma nickname dan ID sesi selama 7 hari. Nggak ada alamat IP dan nggak ada pelacak. | What data is stored? Only your nickname and a session ID for 7 days. No IP address and no trackers. |
| Join | Siap masuk? Pintunya terbuka. Cukup akun Discord. Link pendek buat dibagikan. Klik dihitung per sumber. Buttons Salin, Tersalin, Join Discord. Short links /join, /join/tiktok, /join/instagram, /join/youtube | Ready to join? The door is open. Just a Discord account. Short links to share. Clicks are counted per source. Copy, Copied, Join Discord |
| Footer | Aturan · Privasi · ID | EN. (Preview only: Preview desain. Semua nama dan angka adalah contoh.) | Rules · Privacy · ID | EN |

## 7. Dashboards

| Place | Indonesian | English (draft) |
|---|---|---|
| Titles | Halo, Penghuni / Dashboard Staff / Dashboard Owner. Tags Customer, Staff, Owner | Hello, member / Staff dashboard / Owner dashboard |
| Nav per role | Member: Profil, Privasi, Event saya, Data saya. Staff: Antrean, Tanya langsung, Anggota. Owner: Ringkasan, Kesehatan, Bot server, Teks website | Profile, Privacy, My events, My data / Queue, Live chat, Members / Overview, Health, Bots, Website text |
| Member cards | Profil (Penghuni sejak [TANGGAL GABUNG], Warna profil), Privasi (Tampilkan nama saya di chat tamu, Tampilkan pesan saya di Intip obrolan, Tampilkan lagu dan game saya, Tampilkan saya sebagai booster, Tampilkan badge Lagi live saya, Tersimpan), Event saya, Data saya (Ekspor data, Hapus data), Kartu saya (Unduh PNG, Bagikan, Game favorit), Ulang tahun (Tanggal lahir tanpa tahun, Tgl, Bln, Tampilkan di publik), Checklist anggota baru (Baca aturan, Pilih role, Sapa di chat (isi sendiri), Gabung voice (isi sendiri), n dari 4 langkah selesai, Selesai (otomatis), Belum, Selesai), Laporan saya (Laporan, Banding, Baru, Dikerjakan, Catatan staff), Aktivitas saya | Profile, Privacy, My events, My data, My card, Birthday, New-member checklist, My reports, My activity |
| Staff cards | Antrean (Laporan, Banding, Tiket; Baru, Dikerjakan, Selesai), Tanya langsung (Hapus pesan, Pesan dihapus, Bisukan sesi, Sesi dibisukan, Tutup chat tamu), Peringatan raid ([N] akun baru bergabung dalam 10 menit. Semua tindakan bisa dibatalkan. Tutup chat tamu, Chat tamu ditutup, Naikkan verifikasi, Verifikasi naik, batalkan, Abaikan), Persetujuan unggahan (Setujui, Tolak, Disetujui, Ditolak), Status saran (New, Planned, Doing, Done, Declined), Moderasi mabar (Hapus, Dihapus) | Queue, Live chat, raid alert, Upload approvals, Suggestion status, Mabar moderation |
| Owner cards | Kuota harian (Garis hitam: peringatan di 70 persen. Batas gratis 100.000 permintaan per hari), Kesehatan (Discord API, Webhook, Chat tamu, Normal, Aktif), Bot server (Jockie Music: Musik, CIEL: Voice room sementara, Make it a Quote: Gambar quote, Arcane and ProBot: [fungsi], online), Teks website (Judul beranda with live preview), Giveaway dan poll (Judul, Buat giveaway, Buat poll, Aktif, Selesai), Member of the week (Nominasi dibuka, Umumkan pemenang sekarang, Diumumkan, batalkan), Link pendek ([KLIK] per source), Welcome dan raid (Beri role Customer otomatis setelah baca aturan, Izinkan tombol naikkan verifikasi, Ambang raid), Perks dan playlist (URL playlist, Teks perks booster), Jam ramai | Daily quota, Health, Bots, Website text, Giveaways and polls, Member of the week, Short links, Welcome and raid, Perks and playlist, Busiest hours |
| Demo only | Lihat sebagai (role switcher), Kembali ke website, Semua status dan angka di preview ini adalah contoh | Not shipped |

## 8. Production states and trust pages

| Place | Indonesian | English (draft) |
|---|---|---|
| Empty events | Belum ada event. Nantikan pengumuman berikutnya. | No events yet. Watch for the next announcement. |
| Empty listings (mabar, saran, showcase, playlist) | Belum ada isinya. Jadi yang pertama! | Nothing here yet. Be the first! |
| Data unavailable | Data sementara tidak tersedia. Coba lagi sebentar lagi. | Data is temporarily unavailable. Please try again shortly. |
| Outdated data | Terakhir diperbarui {n} menit lalu | Last updated {n} minutes ago |
| Not enough data (Jam ramai) | Data belum cukup untuk menampilkan jam ramai. | Not enough data yet to show the busiest hours. |
| Guest chat closed | Chat tamu lagi ditutup sementara. Kamu masih bisa baca pesannya. | Guest chat is temporarily closed. You can still read the messages. |
| Guest muted | Kamu tidak bisa mengirim pesan untuk sementara. | You cannot send messages for now. |
| Rate limited | Pelan-pelan ya. Coba lagi sebentar lagi. | Slow down a little. Try again shortly. |
| Login required | Masuk dengan Discord dulu. | Log in with Discord first. |
| Forbidden (403) | Kamu tidak punya akses ke halaman ini. | You do not have access to this page. |
| Not found (404) | Halamannya tidak ketemu. | Page not found. |
| Server error (500) | Ada yang salah di sisi kami. Coba lagi nanti. | Something went wrong on our side. Please try again later. |
| Maintenance | Lagi dirapikan sebentar. Balik lagi nanti ya. | Under maintenance for a moment. Please come back soon. |
| Session expired | Sesi kamu berakhir. Masuk lagi ya. | Your session expired. Please log in again. |
| Privacy policy | Required page. Sections: data yang disimpan, tujuan, lama penyimpanan, siapa yang bisa melihat, hak akses dan hapus data, kontak, pihak ketiga (Discord, Cloudflare), cookie wajib, tamu semua usia. Wording approved by the Owner | Same sections in English |
| Terms and rules | Required page. Link to the server rules, acceptable use of chat and uploads, moderation and appeals, not affiliated with Discord Inc. | Same in English |
| Cookie information | Tiga cookie wajib: sesi login, penghubung login, sesi tamu. Tidak ada cookie pelacak | Three strictly necessary cookies: login session, login binding, guest session. No tracking cookies |
| Accessibility statement | Target WCAG 2.2 AA, kendala yang diketahui, cara melapor | WCAG 2.2 AA target, known gaps, how to report |
