# HARMONY V2 · מדריך תפעול

## מה יש במערכת

| נתיב | מה זה |
|------|-------|
| `/harmony-application/` | טופס הלקוח: 13 שלבים, עברית/אנגלית, מותאם לנייד. אימות מייל ונייד בקוד חד־פעמי, העלאת דרכון, קבלה עם מספר אסמכתה. |
| `/harmony-application/sign.html#t=…` | שער מאובטח לקישורים שנשלחים ללקוח. קוד חד־פעמי לנייד, ואז מעבר לחתימה או הורדת העותק החתום. |
| `/harmony-admin/` | ממשק הניהול: כניסה בסיסמה ובקוד TOTP, רשימת בקשות, עריכה עם גרסאות, תצוגה מקדימה, "הפק לחתימה", ביטול, תור משלוחים ויומן פעולות. |
| `/harmony-api/` | השרת (Node 22 + PostgreSQL + Python/PyMuPDF). |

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
npm test             # מחזור חיים מלא מול ספק דמה (מסד נתונים harmony_test)
npm run typecheck
```

## סביבת בדיקות ב־Railway (staging)

- פרויקט נפרד `harmony-onboarding-staging` (לא נוגע בפרויקט "Harmony - investments system").
- כתובת: `https://harmony-staging.up.railway.app/harmony-application/` · ניהול: `/harmony-admin/`.
- נבנה מ־`harmony/Dockerfile`, ענף `claude/ecstatic-lovelace-uar6mk`; כל push מפעיל פריסה מחדש.
- `scripts/railway-start.sh` פועל רק כש־`ALLOW_MOCK_PROVIDER=1` ו־`NODE_ENV` אינו production. מפתחות ההצפנה נוצרים פעם אחת בכונן הפרטי `/data` ולא נשמרים במשתנים, ב־Git או בלוגים.
- כל הערוצים במצב דמו. בממשק הניהול, בטבלת המשלוחים, הכפתור "הצגת ההודעה (דמו)" מציג את המייל או הודעת ה־WhatsApp שהיו נשלחים, כולל קישור החתימה של הלקוח.
- עצירה מיידית: Railway → השירות harmony → Remove deployment, או מחיקת הפרויקט כולו.
