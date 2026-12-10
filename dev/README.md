# IELTS Vocab Arena — loyiha papkasi

Sayt: https://ielts-platform-livid.vercel.app
GitHub: javoxuzbek00-beep/ielts-platform (`main` ga push qilinsa, Vercel o'zi yangilaydi)

## Papkalar

| Papka | Nima bor |
|---|---|
| `site/` | **Saytning o'zi** (git repozitoriy). Hamma o'zgartirish shu yerda qilinadi. |
| `site/dev/database/` | Supabase jadvallarini yaratuvchi SQL (`supabase-setup.sql`). |
| `site/dev/tools/` | Sinash uchun yordamchi skriptlar: lokal server, skrinshotlar, testlar. |
| `screenshots/` | Dizayn va tekshiruvlar paytida olingan skrinshotlar. |
| `archive/` | Bir martalik eski skriptlar va qoralamalar (saytga kerak emas, tarix uchun). |

## site/ ichida

| Fayl | Vazifasi |
|---|---|
| `index.html` | Butun ilova: dizayn, o'yinlar, takrorlash, profil. |
| `api/ai.js` | Gemini: rasm skaneri, so'zlarni to'ldirish, `word_cache` keshi. |
| `api/auth.js` | Supabase: login, parol, profilni bulutda saqlash. |
| `assets/i18n.js` | Til qatlami: rus tili tanlanganda ekrandagi matnni almashtiradi. |
| `assets/i18n-ru.js` | Ruscha lug'at. **Saytga yangi o'zbekcha matn qo'shilsa, ruschasini shu yerga ham yozing.** |
| `assets/fonts/` | Shriftlar (Unbounded, Golos Text — lotin va kirill). |
| `PRODUCT.md`, `.impeccable/` | Dizayn yo'nalishi bo'yicha hujjatlar. |

## Lokal sinash

```powershell
cd D:\IELTS-Vocab-Arena\site\dev\tools
node devserver.mjs D:/IELTS-Vocab-Arena/site 5600
```

So'ng brauzerda http://localhost:5600 ni oching. Server soxta Supabase bilan ishlaydi,
shuning uchun haqiqiy bazaga hech narsa yozilmaydi. Gemini lokalda o'chiq.

Server ishlab turganda (boshqa oynada):

| Skript | Nima qiladi |
|---|---|
| `node shots-uz.mjs ../../../screenshots uz` | O'zbekcha ekranlar skrinshoti (kompyuter + telefon). |
| `node shots-ru.mjs ../../../screenshots ru` | Ruscha ekranlar skrinshoti. |
| `node harvest.mjs` | Rus rejimida tarjima qilinmay qolgan o'zbekcha matnlarni topadi. |
| `node test-lang-flow.mjs` | Til tanlash, ro'yxat qo'shish, profildan tilni almashtirish testi. |
| `node test-ru-api.mjs` | API: ruscha tarjimaning keshga yozilishi (soxta Gemini bilan). |
| `node test-retry.mjs` | API: Gemini band bo'lganda nechta so'rov ketishi. |
| `node extract-all.mjs ../../index.html out.json` | `index.html` dagi barcha matnlar ro'yxati. |

`fill-ru.mjs` — haqiqiy saytga so'rov yuboradi (Gemini tokeni ketadi): ro'yxatdagi so'zlarga
ruscha tarjima to'ldiradi. Faqat kerak bo'lganda ishlating.

Skriptlar uchun Playwright (`@playwright/cli`, global o'rnatilgan) va Microsoft Edge kerak.

## Saytga chiqarish

```powershell
cd D:\IELTS-Vocab-Arena\site
git add -A
git commit -m "O'zgarish tavsifi"
git push origin main
```

## Supabase

- `word_cache` — umumiy so'zlar keshi: `uz_meaning` va `ru_meaning` yonma-yon.
- `user_data`, `user_data_versions` — profillar va ularning zaxira nusxalari.
