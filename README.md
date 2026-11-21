# LoL Kumanda

League of Legends istemcisini telefondan kontrol et: yataktayken ya da aşağıdayken
sıraya gir, maçı kabul et, şampiyon seç/banla, büyü ve rün ayarla.
Mobil veride de çalışır, aynı Wi-Fi gerekmez.

> Riot Games ile bağlantılı değildir. Sadece istemcinin kendi yerel API'sini (LCU) kullanır,
> oyunda avantaj sağlayan hiçbir şey yapmaz.

## Kurulum

1. **[Son sürümden `LolKumanda.exe`'yi indir](https://github.com/keanos123/lol-kumanda/releases/latest/download/LolKumanda.exe)** ve aç.
   Windows "Bilgisayarınız korundu" derse: *Ek bilgi → Yine de çalıştır*.
   Açılan siyah pencereyi kapatma, simge durumuna küçültebilirsin.
2. İlk açılışta tarayıcıda bir QR kod çıkar. iPhone kamerasıyla okut.
3. Açılan sayfada **Paylaş → Ana Ekrana Ekle**. Ana ekranında *Kumanda* uygulaması olur.

QR kod sadece **senin** bilgisayarını açar, kimseyle paylaşma.

## Neler yapabilir

- Mod seçip lobi kurma, pozisyon seçme, sıraya girme / çıkma
- Maç bulununca sesli uyarı, kabul / reddet, istersen otomatik kabul
- Şampiyon arama, favoriler, seçme / banlama / kilitleme
- Büyü seçimi, rün sayfası değiştirme, önerilen rünleri uygulama
- ARAM'da bekleyen şampiyonları alma, zar atma
- Arkadaş davet etme, gelen davetleri kabul etme, "Tekrar oyna"
- LoL kapalıysa telefondan başlatma

## Seçenekler

- `LolKumanda.exe --qr` → QR kodu tekrar gösterir (yeni telefon eklemek için)
- `LolKumanda.exe --yeni-kod` → eşleşme kodunu değiştirir, eski telefonlar bağlanamaz

## Nasıl çalışır

```
iPhone (web uygulaması) ⇄ Cloudflare Worker (relay/) ⇄ LolKumanda.exe (agent/) ⇄ LoL istemcisi (LCU)
```

- `relay/` — Cloudflare Worker + Durable Object. Telefon arayüzünü yayınlar ve mesajları
  aynı eşleşme kodundaki PC ile telefon arasında taşır. Yükleme: `npm install && npx wrangler deploy`
- `agent/` — Python ile yazılmış bilgisayar programı. Derleme: `.\build.ps1 -Relay https://<adres>.workers.dev`
