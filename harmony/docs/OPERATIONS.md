# HARMONY V2 · מדריך תפעול

## מה יש במערכת

| נתיב | מה זה |
|------|-------|
| `/harmony-application/` | טופס הלקוח: 13 שלבים, עברית/אנגלית, מותאם לנייד. אימות מייל ונייד בקוד חד־פעמי, העלאת דרכון, קבלה עם מספר אסמכתה. |
| `/harmony-application/sign.html#t=…` | שער מאובטח לקישורים שנשלחים ללקוח. קוד חד־פעמי לנייד, ואז מעבר לחתימה או הורדת העותק החתום. |
| `/harmony-admin/` | ממשק הניהול: כניסה בסיסמה ובקוד TOTP, רשימת בקשות, עריכה עם גרסאות, תצוגה מקדימה, "הפק לחתימה", ביטול, תור משלוחים ויומן פעולות. |
| `/harmony-api/` | השרת (Node 22/24 + SQLite + Python/PyMuPDF). |

השרת עומד בפני עצמו. אין תלות ב־WordPress, ב־Elementor או בתוספים, והוא לא משנה את האתר הקיים.

## מחזור החיים של בקשה

```
submitted → review → approved → preparing → awaiting_signature → partial → signed_verified → archived
חריגים: failed · declined · expired · revoked
```

1. **הגשה.** הלקוח ממלא את הטופס. נשמרת רוויזיה 1 (מוצפנת, לא ניתנת לשינוי), ונשלח מייל בדיקה פנימי עם כל השדות והמפתחות אל sivanmen@gmail.com ו־support@sivaninvestgroup.com. ללקוח לא נשלח דבר.
2. **בדיקה ועריכה.** בממשק הניהול רואים את המקור מול הנוכחי ומי שינה כל שדה. כל שמירה דורשת סיבה ויוצרת רוויזיה חדשה. התנאים המסחריים (ריבית, תקופה, דמי ניהול, מועד מימוש, פרטי נכס) ממולאים כאן. לשדות טקסט בעברית יש לאשר איות לטיני לחלק האנגלי.
3. **תצוגה מקדימה.** המסמך המלא, 14 עמודים, עם סימן מים. כוונון מיקום החותמת והחתימה בעמודים 7 ו־14.
4. **הפק לחתימה** (סיוון בלבד: תפקיד issuer, הרשאת can_issue, כניסה עם MFA). בחלון האישור מופיעים הנמען, הנייד, הפרויקט, הסכום, המסלול, התנאים והתיקונים. האישור נקשר לגרסה ולחתימת התוכן (preview hash) בדיוק. שינוי כלשהו אחרי התצוגה גורם לדחייה.
5. **הפקה ושליחה.** השרת מפיק את המסמך הסופי מצילום האישור, נועל ערכים (לא נשארים שדות עריכה), מטמיע חותמת וחתימה ושולח לספק החתימה. ההזמנה יוצאת במייל (הלקוח נמען, סיוון בהעתק גלוי) וב־WhatsApp (אם הלקוח הסכים והנייד אומת).
6. **חתימת הלקוח.** 14 פעולות חתימה, אחת בכל עמוד, ואישור סופי. תאריך החתימה הוא יום ההשלמה בשעון ישראל.
7. **אימות ושמירה.** ה־callback לבדו אינו הוכחה. השרת מאמת מול הספק, מוריד את המקור החתום ואת יומן הראיות, מחשב SHA-256 ושומר אותם לקריאה בלבד.
8. **סיום.** הקובץ החתום נשלח לסיוון (אותו hash בדיוק), והלקוח מקבל מייל תודה מעוצב עם קישור מאובטח לעותק. הבקשה עוברת ל־archived.

## תזמון

* `POST /harmony-api/internal/dispatch` מריץ משימות שהגיע זמנן. n8n קורא לו כל דקה עם Header Auth.
* לעולם לא שני מתזמנים במקביל. `scheduler: "n8n"` או `scheduler: "local"`, ולא שניהם. גם אם יש קריאה כפולה, נעילת advisory ב־PostgreSQL מבטיחה סבב אחד בכל רגע.
* `dispatch_enabled=false` עוצר הכל (ברירת מחדל עד אישור).
* כל משימה ייחודית לפי בקשה, גרסה, משימה, ערוץ ונמען. יש lease, backoff, וסטטוסים blocked, unknown ו־dead. במצב unknown לא שולחים שוב לפני בדיקה מול הספק.

## ביטול והחזרה לאחור

* **ביטול גרסה שהופקה:** בלשונית "חתימה ומשלוחים" לוחצים "ביטול הגרסה שהופקה" ומציינים סיבה. המעטפה מבוטלת אצל הספק, כל הקישורים מנוטרלים והמשלוחים הפתוחים נעצרים. אם הלקוח כבר השלים חתימה, אי אפשר לבטל והבקשה מסומנת לבדיקה ידנית.
* **עצירת חירום של כל המשלוחים:** `UPDATE settings SET value='false' WHERE key='dispatch_enabled'` (או השבתת ה־workflow ב־n8n).
* **ניסיון חוזר:** משימה חסומה או שנכשלה מקבלת כפתור "ניסיון חוזר" אחרי תיקון הסיבה.
* **פריסה חוזרת:** השרת אינו שומר מצב בזיכרון. מספיק לפרוס את הגרסה הקודמת. המיגרציות מוסיפות טבלאות בלבד.

## התקנה

```bash
npm ci
pip install -r requirements.txt
npm run migrate
NEW_USER_PASSWORD='…' node scripts/create-user.ts sivan@… 'Sivan Menahem' issuer --can-issue   # prints the TOTP secret once
npm start
```

משתני סביבה (בקובץ מחוץ ל־Git, הנתיב ב־`HARMONY_ENV_FILE`): `DATABASE_URL`, `DATA_KEY` (32 בתים, base64), `APP_SECRET`, `DISPATCH_TOKEN`, `PUBLIC_BASE_URL`, `PRIVATE_DIR`, ובמצב חי גם `RESEND_API_KEY`, `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, `POWERDOC_API_KEY`, `POWERDOC_ACCOUNT_TOKEN`, `POWERDOC_CALLBACK_TOKEN`. דוגמה ללא סודות: `.env.example`.

`PRIVATE_DIR` (מחוץ לשורש הציבורי ול־Git) מכיל את `Config.json`, `assets/stamp.webp`, `assets/signature.webp`, `store/` (דרכונים ומסמכים, כתיבה חד־פעמית 0400) ו־`outbox-mock/`.

## בדיקות

```bash
npm run verify       # מבנה ה־PDF והמיפוי (218 שדות)
npm test             # מחזור חיים מלא מול ספק דמה (קובץ SQLite זמני)
npm run typecheck
```

## סביבת בדיקות על JetServer (staging), תחת sivaninvestgroup.com

> לפי החלטת סיוון, המערכת מתארחת ורצה **רק** על השרת ב־JetServer. אין שירותי אירוח חיצוניים: Railway הוסר, וה־workflow ב־n8n נמחק. התזמון מקומי בלבד.

האתר וה־WordPress הקיימים לא משתנים. נוספו רק תיקיות חדשות:

| מיקום בשרת | תוכן | ציבורי? |
|---|---|---|
| `~/sivaninvestgroup.com/harmony-application/`, `harmony-admin/`, `harmony-shared/` | קבצי HTML/JS/CSS בלבד, עם `.htaccess` משלהם (CSP, noindex, בלי cache) | כן |
| `/harmony-api/` | אפליקציית Node (CloudLinux Node.js selector / Passenger), קובץ הפעלה `app.cjs` | כן (API בלבד) |
| `~/harmony-app/` | קוד השרת, ‎`.venv` של Python לרנדור ה־PDF | לא, מחוץ לשורש |
| `~/harmony-private/` | ‎`.env` (מפתחות שנוצרו בשרת), `Config.json`, נכסי דמו, מסד SQLite, מסמכים | לא, chmod 700 |

- התקנה ועדכון: מעלים את הקוד ל־`~/harmony-app` ומריצים `sh deploy/jetserver/setup.sh`. הסקריפט אידמפוטנטי ופועל רק כש־`HARMONY_ENV=staging` ו־`ALLOW_MOCK_PROVIDER=1`.
- המטמון: LiteSpeed מגדיר לקבצים סטטיים מטמון דפדפן של חודש ברמת השרת. לכן דפי ה־HTML מוגשים דרך `harmony-page.php` שבאותה תיקייה (no-store), וקישורי JS/CSS מקבלים `?v=<hash>` בכל פריסה (`deploy/jetserver/version_assets.py`).
- חומת האש של האחסון חוסמת גוף בקשה בינארי, ולכן העלאת קבצים נעשית ב־base64.
- הסודות לא עוברים במשתני הסביבה של ה־selector, כי שם הם גלויים בממשק. `app.cjs` טוען את `~/harmony-private/.env`.
- `HARMONY_ENV` גובר על `NODE_ENV`, כי Passenger מגדיר `NODE_ENV=production` גם בהתקנת בדיקות.
- תזמון: `scheduler: "local"` בתוך התהליך, וגיבוי ב־cron של `scripts/dispatch-once.ts`. נעילת `locks` במסד מונעת ריצה כפולה. ה־workflow ב־n8n נשאר כבוי.
- מייל: `mail.provider = "sendmail"` (ה־MTA המקומי של השרת). בסביבת הבדיקות נשלח מייל אמיתי **רק** לכתובות ב־`mail.live_allowlist` (sivanmen@gmail.com, support@sivaninvestgroup.com). מייל שיש בו נמען אחר (לקוח) נשמר כדמו ולא יוצא מהשרת. החלפה: `HARMONY_MAIL_PROVIDER=mock|sendmail sh deploy/jetserver/setup.sh`.
- **דרישת DNS למייל:** Gmail דוחה מיילים לא מאומתים (550 5.7.26). לדומיין sivaninvestgroup.com אין רשומת SPF ואין DKIM ב־Cloudflare, ולכן כל מייל מהשרת ל־Gmail נדחה. ראו GAPS.
- מנהלים: `scripts/create-user.ts` (סיסמה ו־TOTP ממשתני סביבה בלבד), `scripts/disable-user.ts <email>` (משבית ומנתק, לא מוחק). משתמש הדמו `sivan.demo@example.com` הושבת; המנהל היחיד הוא sivanmen@gmail.com.
- מיגרציות: `scripts/migrate.ts` רושם כל קובץ ב־`schema_migrations` אחרי שהורץ. `002_client_receipt` בונה מחדש את טבלת `outbox` (SQLite לא יכול לשנות CHECK).
- ערוצי WhatsApp והחתימה במצב דמו. בממשק הניהול, בטבלת המשלוחים, הכפתור "הצגת ההודעה (דמו)" מציג את המייל או הודעת ה־WhatsApp שהיו נשלחים.
- עצירה מיידית: cPanel → Setup Node.js App → `harmony-app` → Stop, או מחיקת התיקיות `harmony-application`, `harmony-admin` ו־`harmony-shared`.

## טיוטות, reCAPTCHA ואנליטיקס

* **טיוטות:** השלב הראשון בטופס הוא פרטי קשר (שם, נייד, מייל). במעבר ממנו נוצרת טיוטה (`POST /harmony-api/drafts`, מוגן ב־reCAPTCHA, פעולה `harmony_start`). כל מעבר שלב שומר אותה (`PUT /harmony-api/drafts/:token`). הטוקן נשמר רק בזיכרון הדף. בשרת נשמר רק ה־hash שלו, והנתונים מוצפנים (AES-256-GCM). צילום הדרכון אינו נשמר בטיוטה. בהגשה הטיוטה מסומנת "נשלח" ומקושרת לבקשה. בממשק הניהול: רשימה "טפסים שהתחילו ולא נשלחו" עם השלב שאליו הגיע הלקוח, כרטיס לכל שלב, כפתורי התקשרות / WhatsApp / מייל, ומחיקה. ניקוי אוטומטי אחרי `drafts.retention_days` (60).
* **reCAPTCHA v3:** מפתח האתר `recaptcha.site_key` ב־Config. המפתח הסודי `RECAPTCHA_SECRET` נשמר ב־`.env` הפרטי או במסך החיבורים. הסף נקבע ב־`recaptcha.min_score` (0.5). בייצור, בלי מפתח סודי, השרת מחזיר 503 ולא מקבל הגשות.
* **אנליטיקס:** Google tag `analytics.google_tag_id` (GT-PBCD7MWV, אותו תג של האתר). Consent Mode: `analytics_storage` מופעל רק אם יש הסכמה לסטטיסטיקה ב־Complianz (`cmplz_statistics=allow`). הפרסום כבוי תמיד. האירועים הם `harmony_form_start`, `harmony_step_view`, `harmony_step_complete` ו־`harmony_submit`, עם מספר שלב, מזהה שלב, שפה ומסלול בלבד, **בלי פרטים אישיים**.
* **CSP:** לטופס יש `.htaccess` נפרד (`deploy/jetserver/static-form.htaccess`) שמתיר רק את google.com/recaptcha, gstatic.com/recaptcha, googletagmanager.com ו־google-analytics.com. ממשק הניהול נשאר בלי צדדים שלישיים.

## חיבורים והגדרות (ממשק הניהול ← "חיבורים והגדרות")

* זמין רק למשתמש עם הרשאת הפקה. **כל שינוי דורש קוד עדכני מאפליקציית האימות**, וכל שינוי נרשם ביומן.
* מפתחות (Resend, PowerDoc API Key + AccountToken, WhatsApp, reCAPTCHA) נשמרים מוצפנים ב־`PRIVATE_DIR/connections.enc`, וגוברים על `.env`. הדף מציג רק "מוגדר / חסר", ולעולם לא את הערך.
* הגדרות:
  * ספק מייל: דמו, sendmail או Resend.
  * ספק חתימה: דמו או PowerDoc. דמו אסור בייצור.
  * מי שולח את בקשת החתימה: PowerDoc או המערכת שלנו.
  * ערוץ PowerDoc: מייל או SMS.
  * עותק חתום מ־PowerDoc.
  * תאריך החתימה במסמך: ברירת המחדל היא **יום השליחה**.
  * מזהי תבנית PowerDoc.
* כפתורי "בדיקת חיבור" קוראים בלבד: לא נשלח מייל ולא נצרכת שליחה ב־PowerDoc.
* **חותמת וחתימה:** העלאת PNG/JPG/WebP. הקובץ מומר ל־WebP, הרקע הלבן מוסר, והוא נשמר ב־`PRIVATE_DIR/assets` (הגרסה הקודמת נשמרת כ־`.prev`). כששני הקבצים הועלו, ה־SHA-256 שלהם נרשם, ורק אז מותרת הפקה בייצור.
* **שליחה על ידי PowerDoc:**
  * PowerDoc שולחת ללקוח את בקשת החתימה (`allowSend=true`, `target=Email` או `Phone`).
  * סיוון מקבל מהמערכת מייל "נשלחה בקשת חתימה".
  * ללקוח לא נשלח מייל הזמנה נוסף מהמערכת.
  * הזמנת WhatsApp, אם הלקוח הסכים ו־WhatsApp מחובר, נשלחת מהמערכת שלנו, כי ב־PowerDoc אין WhatsApp.


## PowerDoc: כלי תפעול (`scripts/powerdoc.ts`)
הכלי משתמש רק בנתיבים המתועדים ולא מדפיס מפתחות. מריצים אותו בשרת עם `HARMONY_ENV_FILE` ו־`PRIVATE_DIR`.

| פקודה | מה היא עושה |
|---|---|
| `check` | תיקיות וטפסים |
| `events <EOT id>` | מאזינים רשומים |
| `register <EOT id>` | רישום SignedWithToken / Opened / ReOpened / Blocked עם `POWERDOC_CALLBACK_TOKEN` |
| `probe-link <envelopeId>` | קישור בדיקה ללא שליחה |
| `block <submissionId>` | ביטול |

**הפעלה חיה:** במסך "חיבורים והגדרות" ← ספק חתימה = powerdoc. לפני כן חייבים לתקן SPF/DKIM, אחרת המשקיע לא יקבל את העותק החתום במייל.

## עדכון 14.12.2026 · כניסה, מייל וחתימה פעילים בסביבת הבדיקות

* **כניסה לניהול:** מייל וסיסמה בלבד, לבקשת סיוון (`"admin": { "mfa_required": false }` ב־`Config.json` הפרטי). גם שינויים במסך החיבורים לא דורשים קוד. החזרת אימות דו־שלבי: `true` (או מחיקת המפתח) והפעלה מחדש. CSRF, נעילה אחרי 10 ניסיונות ב־15 דקות ויומן כניסות נשארים.
* **מייל:** `mail.provider = "resend"`. הדומיין sivaninvestgroup.com מאומת ב־Resend (DKIM ב־`resend._domainkey`, SPF על `send.`), ולכן Gmail מקבל. המפתח בשרת הוא מפתח שליחה בלבד, מוגבל לדומיין (`harmony-jetserver-sending`), ב־`.env` הפרטי. ה־allowlist של סביבת הבדיקות נשאר.
* **חתימה:** `signature.provider = "powerdoc"`, PowerDoc שולח ללקוח במייל. לא נשלח `externalID`, כי PowerDoc מצמיד אותו לשם הלקוח בהזמנה.
* **SPF/DKIM של שרת ה־cPanel** (רק אם חוזרים ל־sendmail): DKIM `default._domainkey` קיים בשרת ולא פורסם ב־Cloudflare. רשומת SPF לשורש הדומיין לא נוספה, כי לא ידוע אילו שירותים נוספים שולחים בשם הדומיין.

## מעבר לייצור · 14.12.2026 (באישור סיוון)

* בשרת: `HARMONY_ENV=production`, `ALLOW_MOCK_PROVIDER=0` (גיבוי של ‎`.env` נשמר לצדו).
* מיילים נשלחים לכל לקוח. הגבלת הנמענים (`live_allowlist`) לא פעילה בייצור.
* ספק החתימה הוא PowerDoc. ספק הדמו חסום, ומסכי הדמו מחזירים 404.
* מעקף reCAPTCHA לא פועל בייצור. אם Google לא זמין, השליחה נכשלת (fail closed). החיבור והסוד נבדקו מהשרת.
* WhatsApp עדיין לא מחובר. בייצור המשימה נרשמת `skipped:whatsapp_not_connected` ולא נשלח דבר. הלקוח מקבל מייל.
* גיבוי: כל לילה ב־03:17 נשמר עותק של מסד הנתונים ב־`~/harmony-private/backups`, עם בדיקת תקינות. העותקים נשמרים 30 יום. המסמכים עצמם נשמרים ב־`~/harmony-private/store`, והם מכוסים בגיבוי החשבון של האחסון.
* פריסה: `setup.sh` רץ רק בסביבת בדיקות. בייצור מעלים קבצים ל־`~/harmony-app`, מריצים את שלב 6 (העתקת הדפים הסטטיים ו־`version_assets.py`) ומפעילים מחדש.

## ניהול בקשות: ביטול ומחיקה · 14.12.2026

* **ביטול ההרשמה** (בעלים בלבד, עם סיבה): אפשרי בכל שלב. קישור חתימה פתוח נחסם גם אצל PowerDoc, ומשלוחים שעוד לא יצאו מתבטלים. הסטטוס עובר ל"בוטלה". הנתונים, המסמכים והיומן נשמרים.
* **מחיקה לצמיתות** (בעלים בלבד, עם סיבה ואישור בהקלדת האסמכתה): נמחקים כל הנתונים, הגרסאות, המסמכים, הקבצים והיומן של הבקשה. קישור פתוח נחסם קודם אצל PowerDoc. אם החסימה נכשלת, לא נמחק דבר. ביומן הכללי נשארים רק האסמכתה, הסיבה ומי מחק. ההיתר למחיקה ניתן דרך טבלת `purge_allow` (מיגרציה 004), כך שגרסאות ויומן של בקשות אחרות נשארים בלתי ניתנים למחיקה.
* לפני העלייה לאוויר נמחקו כל 10 בקשות הבדיקה, טיוטת הבדיקה וקבצי הדמו. לפני המיגרציה נשמר גיבוי ב־`~/harmony-private/backups/pre-004-*.db`.

## ערוץ השליחה של PowerDoc

* "חיבורים והגדרות" ← "ערוץ השליחה של PowerDoc": אפשר לבחור מייל מ־PowerDoc, SMS מ־PowerDoc, או SMS מ־PowerDoc יחד עם מייל ממותג שלנו ללקוח (סיוון בהעתק).
* SMS נשלח רק למספר נייד ישראלי. ללקוח עם מספר מחו״ל PowerDoc שולחת מייל.
* **בדיקת SMS חיה (14/12/2026, באישור סיוון, למספר שלו):** PowerDoc קיבלה את הבקשה (`target=Phone`), ולוח הבקרה שלה רשם "נשלח ... ב־SMS". המסמך בוטל מיד אחרי הבדיקה (`block`).
* **WhatsApp:**
  * ב־PowerDoc קיימת הרחבה בתשלום, "שליחה בוואטסאפ ישיר": קרדיט אחד לכל שליחה, כולל שליחה חוזרת, בנוסף לחיוב השליחה. לפי המדריך שלהם היא זמינה גם ב־API.
  * בחשבון ההרחבה **זמינה אבל לא פעילה**.
  * בתיעוד ה־API מופיעים רק `Phone` ו־`Email`. ערך ה־`target` של WhatsApp לא מתועד.
  * ניסיון אחד עם `target=WhatsApp` בזמן שההרחבה כבויה: ה־API קיבל את הבקשה, אבל PowerDoc רשמה אותה "בדפדפן". כלומר לא נשלח דבר בשום ערוץ. גם המסמך הזה בוטל.
  * להפעלה צריך:
    1. להפעיל את ההרחבה ב"ניהול הרחבות".
    2. למלא את "פרטי התקשרות ללקוחות שלך" ב"הגדרות".
    3. לוודא שיש קרדיטים.
    4. לבקש מתמיכת ה־API של PowerDoc את ערך ה־`target` הנכון.
    5. להריץ שוב `channel-test`.
  * עד אז לא מוגדר ערוץ WhatsApp במערכת.
* בדיקה חוזרת: `node scripts/powerdoc.ts channel-test Phone 05XXXXXXXX <pdf>`. הבדיקה שולחת מסמך בדיקה בן עמוד אחד, ואחריה מריצים `block <submissionId>`. שולחים רק למספר של סיוון.
