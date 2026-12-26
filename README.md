# CamiYoca API

Server Express 5, Socket.IO (WebSocket), TypeScript, Prisma 7 dan PostgreSQL untuk game kejar-kejaran berbasis GPS. [Status produksi](https://camiyoca-be.yanzz.dev/health) memeriksa tabel profil, kesiapan konfigurasi Firebase, dukungan WebSocket, dan revisi yang terpasang. Klien [Android](https://github.com/CamiYoca/CamiYoca-FE) mewajibkan login Firebase. REST API melayani autentikasi, profil, dan statistik, sedangkan WebSocket (`wss://camiyoca-be.yanzz.dev/socket.io`) melayani lobi, lokasi GPS, radar, tag, voting, hasil ronde, dan Main Lagi secara real-time.

## Menjalankan dan menguji

Gunakan Node.js 24 dan database PostgreSQL khusus pengembangan. Salin `.env.example` ke `.env`, lalu isi `DATABASE_URL`. Jangan menjalankan tes dengan database produksi.

```sh
npm ci
npm run build
npm run migrate
npm run lint
npm run typecheck
npm test
npm start
```

Untuk pengembangan gunakan `npm run dev` setelah generate dan migrasi. Tes HTTP memakai verifikator khusus tes dan PostgreSQL asli. Tanpa `DATABASE_URL` tes integrasi database dilewati. Identitas uji tidak dapat dipilih lewat konfigurasi server.

## Akun

Setel `FIREBASE_PROJECT_ID` sesuai `project_info.project_id` pada konfigurasi aplikasi Android dan mulai ulang. Aktifkan Google dan Email/Password di Firebase Authentication. Aplikasi Android mengirim **Firebase ID token** di header `Authorization: Bearer <ID_TOKEN>` untuk setiap permintaan ke `/api/v1`. Server memeriksa tanda tangan, waktu berlaku dan proyek menggunakan Firebase Admin. Tidak ada unggahan private key akun layanan untuk alur ini. Verifikasi ini tidak mengecek pencabutan sesi sebelum token kedaluwarsa.

- `POST /api/v1/auth/firebase` membuat atau memuat profil pemain.
- `GET /api/v1/me` mengambil profil dan statistik. `PATCH /api/v1/me` menerima `{"name":"Biru"}` dengan panjang 1–10 karakter.
- Ketiganya menghasilkan `{success:true,data:{id,name,email,played,wins,tags}}`. Email diambil dari token, tidak disimpan di database. Pemulihan sandi melalui Firebase di Android.
- Respons gagal mengikuti `{success:false,message}`. Status 401 untuk token hilang atau tidak sah, 403 untuk hak akses, 404 untuk room yang tidak ada, 409 untuk konflik permainan, dan 503 bila Firebase belum disetel. Tidak ada akses anonim ke room.

## Permainan (WebSocket Real-Time & REST)

Klien Android terhubung lewat WebSocket murni (`transports: ["websocket"]`) ke `wss://camiyoca-be.yanzz.dev/socket.io` dengan token Firebase di `auth.token` (atau header `Authorization: Bearer <ID_TOKEN>`, tidak pernah di query URL). Setiap event klien memakai acknowledgement RPC `{ok:true,data}` atau `{ok:false,status,message}`, dan server langsung mengirim proyeksi privat masing-masing pemain lewat push event:

| Event WebSocket | Arah | Kegunaan |
| --- | --- | --- |
| `room:current` | Klien → Server | Pulihkan room aktif milik akun setelah koneksi pulih atau aplikasi dibuka ulang. |
| `room:create` | Klien → Server | Buat lobi baru dengan pengaturan zona dan mode. |
| `room:join` | Klien → Server | Gabung ke lobi lewat `{code}` dan kirim pembaruan instan ke anggota lain. |
| `room:get` | Klien → Server | Ambil status terbaru room `{code}` sekaligus berlangganan pembaruan. |
| `room:ready` | Klien → Server | Ubah status siap `{code, ready}` secara real-time. |
| `room:settings` | Klien → Server | Host mengubah pengaturan `{code, settings}`. |
| `room:kick` | Klien → Server | Host mengeluarkan anggota `{code, targetId}`. |
| `room:start` | Klien → Server | Host memulai ronde `{code}` dan mendorong peran privat ke tiap pemain. |
| `room:action` | Klien → Server | Kirim aksi `{code, action}` (GPS, radar, tag, thaw, misi, lapor, voting). |
| `room:leave` | Klien → Server | Keluar dari lobi atau ronde aktif `{code}`. |
| `room:rematch` | Klien → Server | Buat atau gabung lobi **Main Lagi** memakai kode ronde sebelumnya `{code}`. |
| `room:state` | Server → Klien | Push snapshot privat terbaru saat anggota berubah, aksi terjadi, ronde berdetak, atau hasil selesai. |
| `room:kicked` | Server → Klien | Notifikasi instan saat pemain dikeluarkan host dari lobi. |
| `room:closed` | Server → Klien | Notifikasi saat lobi kedaluwarsa karena tidak aktif. |

Endpoint REST `/api/v1/rooms` tetap tersedia sebagai kompatibilitas dan memakai mesin aturan `Rooms` yang sama. Semua operasi memakai JSON. Contoh badan `room:create` / `POST /rooms` untuk host berikut memakai koordinat ilustratif.

```json
{"mode":"classic","radius":100,"lat":-6.2,"lng":106.8,"tagDistance":2,"swap":false}
```

Mode yang didukung adalah `classic`, `infection`, `freeze`, `closing`, `battle`, `vip`, `blackout` dan `impostor`. Pilih radius 50, 75 atau 100 meter dan jarak tag 0.3, 1 atau 2 meter. Gunakan kode empat huruf dari respons sebagai `:code`.

| Permintaan | Kegunaan |
| --- | --- |
| GET /rooms/current | Pulihkan room aktif milik akun yang masuk setelah aplikasi dibuka ulang atau koneksi terputus. Respons 200 memuat data room lengkap sesuai hak pemain atau `{"success":true,"data":{"code":null}}` jika keanggotaan berakhir. Permintaan berulang tidak menambah pemain atau mengubah status siap. |
| POST /rooms/:code/join | Masuk ke lobi. Tiap anggota mendapat indeks avatar unik 0–5. |
| GET /rooms/:code | Ambil kondisi room dan informasi permainan yang boleh dilihat pengguna ini. |
| POST /rooms/:code/settings | Host mengirim pengaturan lengkap. Tamu perlu menyatakan siap lagi. |
| POST /rooms/:code/ready | Kirim `{"ready":true}`. |
| POST /rooms/:code/kick | Host mengirim `{"targetId":"id-pemain"}` saat di lobi. |
| POST /rooms/:code/start | Host memulai setelah 2–6 pemain siap. Impostor memerlukan tepat 6 pemain. |
| POST /rooms/:code/action | Kirim satu aksi. Respons berisi keadaan terkini sehingga klien tidak perlu langsung membaca ulang. |
| POST /rooms/:code/leave | Keluar. Host lobi yang keluar digantikan anggota berikutnya. |
| POST /rooms/:code/rematch | Setelah hasil keluar, pemain pertama yang memilih Main Lagi menjadi host lobi baru. Anggota lain memanggil endpoint yang sama memakai kode lama untuk masuk lobi baru. Avatar lama dipakai selama masih tersedia. |

Data room berisi `code`, `hostId`, `settings`, `members`, `roundId` dan `game`. Sebelum mulai, `game` bernilai null. Gunakan waktu server dalam milidetik Unix dari `game.now`, `startsAt`, `huntAt` dan `endsAt`. Ronde berdurasi 10 menit setelah undian 5 detik. Gunakan `game.self` untuk peran sendiri, `game.radar` untuk pin yang diizinkan, dan `game.result` untuk hasil akhir.

| Contoh aksi | Aturan server |
| --- | --- |
| `{"type":"location","lat":-6.2,"lng":106.8}` | Kirim posisi aktual sekitar sekali per detik selama bermain, termasuk saat rapat. Setelah 30 detik tanpa pembaruan, pemain dianggap keluar. Di luar zona selama 10 detik mengeliminasi pemain. |
| `{"type":"radar"}` | Hunter melihat Runner aktif selama 5 detik, jeda 30 detik sejak aktivasi. Blackout menonaktifkan Radar. |
| `{"type":"tag","targetId":"id-pemain"}` | Sesudah waktu kabur 60 detik, atau 120 detik untuk Impostor. Kedua perangkat harus memperbarui posisi setelah 2 detik kontak. |
| `{"type":"thaw","targetId":"id-pemain"}` | Cairkan rekan yang membeku di Freeze Tag menggunakan aturan kontak. |
| `{"type":"mission","missionId":4}` | Periksa misi aktif dan lokasi dalam radius 5 meter. Klien memeriksa jawaban minigame. |
| `{"type":"report","targetId":"id-korban"}` | Pilih ID di `game.reportable`. Saksi aktif dalam 5 meter saat tag dapat melapor. |
| `{"type":"vote","targetId":null}` | Gunakan ID pemain aktif lain atau null untuk melewati voting. |

## Operasi dan batasan

- Proses tunggal menyimpan lobi dan posisi dalam RAM. Lobi tidak aktif kedaluwarsa setelah 30 menit dan hasil room tersedia selama 5 menit. Restart atau deploy menghentikan ronde aktif. Jadwalkan deploy di luar sesi bermain.
- PostgreSQL privat menyimpan akun, ronde selesai dan hasil tiap pemain. Tidak ada riwayat koordinat di tabel. Log aplikasi produksi tidak mencatat badan permintaan atau respons. Jangan menyimpan token di URL.
- Jarak dihitung dari koordinat yang dilaporkan perangkat. Ketepatan jarak pendek dan kejujuran perangkat belum terverifikasi. Uji jarak tag dan radius saksi di lapangan sebelum mengandalkannya.
- GitHub Actions menguji pull request dan push ke main memakai PostgreSQL sementara. Setelah lulus di main, Actions mengirim commit ke mirror Git privat melalui kunci khusus git-receive-pack, memanggil webhook Coolify, lalu mencocokkan revisi di /health. Coolify membaca mirror dengan kunci terpisah, membangun Dockerfile dan menerapkan migrasi saat startup.
- GitHub Secrets backend memakai `MIRROR_KEY`, `MIRROR_KNOWN_HOST`, `MIRROR_REMOTE`, `COOLIFY_WEBHOOK` dan `COOLIFY_DEPLOY_TOKEN`. Token dibatasi untuk deploy aplikasi ini. `DATABASE_URL` dan `FIREBASE_PROJECT_ID` hanya tersedia saat runtime di Coolify. Batas aplikasi 448 MiB dan PostgreSQL 384 MiB.
